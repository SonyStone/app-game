import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * Architecture fitness test for `apps/paint/src`.
 *
 * Every folder under `features/` is a feature whose `index.ts` is its contract. Code outside a feature (another
 * feature, a variant, `shared/`, `app/`, `pressure/` or `main.tsx`) reaches it only through that contract, and
 * features depend on each other in one direction. Tests count as well: a test that needs another feature's internals
 * belongs to that feature.
 */
describe('feature boundaries', () => {
  const edges = scanSources(sourceRoot);

  it('keeps operator families independent of the full session and each other', () => {
    const registry = 'features/operators/paintOperators.ts';
    const families = new Set(edges.filter((edge) =>
      edge.from === registry && edge.to.endsWith('Operators.ts')
    ).map((edge) => edge.to));

    expect(families.size).toBeGreaterThan(1);
    expect(edges.filter(({ from, to }) =>
      families.has(from) && (families.has(to) || to === registry || to === 'features/operators/index.ts')
    )).toEqual([]);
  });

  it('keeps brush state, storage and conflict resolution independent of the live tool controller', () => {
    const state = 'features/brush/brushToolState.ts';
    const storage = 'features/brush/brushToolStorage.ts';
    const merge = 'features/brush/brushMerge.ts';
    const modules = new Set([state, storage, merge]);

    expect(edges.filter(({ from, to }) => {
      if (!modules.has(from)) {
        return false;
      }

      return to === 'features/brush/createBrushTools.ts' || to === 'features/brush/index.ts' ||
        (modules.has(to) && to !== state);
    })).toEqual([]);
  });

  it('imports other features only through their index.ts', () => {
    const deep = edges
      .filter(isForbiddenImport)
      .map((edge) => `${edge.from}:${edge.line} (${edge.kind}) -> ${edge.to}`);

    expect(deep).toEqual([]);
  });

  it('keeps every deep-import allowlist entry in use', () => {
    const used = new Set(edges.filter(isDeepFeatureImport).map(exceptionKey));

    expect([...deepImportAllowlist].filter((entry) => !used.has(entry))).toEqual([]);
  });

  it('does not import its own feature through the index.ts', () => {
    const selfBarrel = edges
      .filter((edge) => isFeatureIndex(edge.to) && ownerOf(edge.from) === ownerOf(edge.to))
      .map((edge) => `${edge.from}:${edge.line} -> ${edge.to}`);

    expect(selfBarrel).toEqual([]);
  });

  it('has no value import cycles between features', () => {
    expect(ownerCycles(edges.filter((edge) => !edge.typeOnly))).toEqual([]);
  });

  it('has no type-only import cycles between features', () => {
    expect(ownerCycles(edges)).toEqual([]);
  });

  it('keeps raw session factories out of hosts', () => {
    expect(rawHostCapabilities()).toEqual([]);
  }, 20_000);

  it('treats an empty re-export as a value reference and a type-only one as a type reference', () => {
    const kinds = (text: string) =>
      moduleReferences(ts.createSourceFile('probe.ts', text, ts.ScriptTarget.Latest, true)).map((reference) => [
        reference.kind,
        reference.typeOnly
      ]);

    expect(kinds("export {} from './other';")).toEqual([['export', false]]);
    expect(kinds("export { type Size } from './other';")).toEqual([['export', true]]);
  });

  it('detects deep references and cycles from source text', () => {
    const root = mkdtempSync(join(tmpdir(), 'paint-boundary-'));
    try {
      const sources = {
        'features/brush-library/maxBrushSize.ts': "export * from '../color';",
        'features/engine/paint.worker.ts': "import type { Palette } from '../color';",
        'features/engine/openPaintTransport.ts': '',
        'features/other/index.tsx': '',
        'features/color/index.ts': `
          import '@app-game/paint/features/brush-library/maxBrushSize.ts';
          export * from '../brush-library/maxBrushSize.js';
          void import('/src/features/engine/paint.worker.ts?worker');
          type Size = import('../brush-library/maxBrushSize').Size;
          import type Only = require('../brush-library/maxBrushSize');
          import type { Size as BrushSize } from '../brush-library/maxBrushSize';
          import Value = require('../brush-library/maxBrushSize');
          import '../other';
        `,
        'shared/declarations.d.ts': `/// <reference path="../features/brush-library/maxBrushSize.ts" />
          import { type Size } from '../features/brush-library/maxBrushSize.js';
        `,
        'shared/mocks.test.ts': `
          vi.doMock('../features/engine/openPaintTransport');
          vi.unmock('../features/engine/openPaintTransport');
          vi.importActual('../features/engine/openPaintTransport');
          vi.importMock('../features/engine/openPaintTransport');
          require('../features/engine/openPaintTransport');
        `,
        'variants/lego/LegoStudio.test.tsx': `
          vi.mock('@app-game/paint/testing/features/engine/openPaintTransport');
          import '@app-game/paint/testing/features/engine/openPaintTransport';
        `
      };
      for (const [name, source] of Object.entries(sources)) {
        const file = join(root, 'src', name);
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, source);
      }
      writeFileSync(
        join(root, 'package.json'),
        JSON.stringify({
          name: '@app-game/paint',
          exports: { './testing/features/engine/openPaintTransport': './src/features/engine/openPaintTransport.ts' }
        })
      );

      const edges = scanSources(join(root, 'src'));
      const violations = edges.filter(isForbiddenImport);
      expect(
        violations
          .filter((edge) => edge.from === 'features/color/index.ts')
          .map(({ kind, to, typeOnly }) => [kind, to, typeOnly])
      ).toEqual([
        ['import', 'features/brush-library/maxBrushSize.ts', false],
        ['export', 'features/brush-library/maxBrushSize.ts', false],
        ['import()', 'features/engine/paint.worker.ts', false],
        ['import type', 'features/brush-library/maxBrushSize.ts', true],
        ['import = require', 'features/brush-library/maxBrushSize.ts', true],
        ['import', 'features/brush-library/maxBrushSize.ts', true],
        ['import = require', 'features/brush-library/maxBrushSize.ts', false],
        ['import', 'features/other/index.tsx', false]
      ]);
      expect(
        violations.filter((edge) => edge.from.endsWith('.d.ts')).map(({ kind, typeOnly }) => [kind, typeOnly])
      ).toEqual([
        ['reference path', true],
        ['import', true]
      ]);
      expect(violations.filter((edge) => edge.from === 'shared/mocks.test.ts').map((edge) => edge.kind)).toEqual([
        'vi.doMock',
        'vi.unmock',
        'vi.importActual',
        'vi.importMock',
        'require'
      ]);
      expect(
        edges.filter((edge) => edge.from.startsWith('variants/')).map((edge) => [edge.kind, isForbiddenImport(edge)])
      ).toEqual([
        ['vi.mock', false],
        ['import', true]
      ]);
      expect(ownerCycles(edges.filter((edge) => !edge.typeOnly))).toEqual([
        'features/brush-library <-> features/color'
      ]);
      expect(ownerCycles(edges)).toEqual(['features/brush-library <-> features/color <-> features/engine']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('requires a production importer outside the exporting package for every public subpath', () => {
    const importers = productionImports(resolve(sourceRoot, '../../..'));
    const unused = packageRoots.flatMap((root) => {
      const manifest = readManifest(root);
      return (
        Object.keys(manifest.exports)
          // A package root is its primary public contract, even without a workspace importer.
          .filter((entry) => entry !== '.' && !isTestingEntry(entry))
          .map((entry) => manifest.name + entry.slice(1))
          .filter((specifier) => ![...(importers.get(specifier) ?? [])].some((file) => !file.startsWith(root + sep)))
      );
    });
    expect(unused).toEqual([]);
  });

  it('keeps testing entries out of production code', () => {
    const workspace = resolve(sourceRoot, '../../..');
    const leaks = [...productionImports(workspace)]
      .filter(([specifier]) => /^@app-game\/paint(?:-core|-gpu)?\//.test(specifier) && isTestingEntry(specifier))
      .flatMap(([specifier, files]) => [...files].map((file) => `${relative(workspace, file)} -> ${specifier}`));
    expect(leaks).toEqual([]);
  });

  it.each(packageRoots)('%s exports only explicit extensionless keys backed by files', (root) => {
    const { exports } = readManifest(root);
    for (const [entry, target] of Object.entries(exports)) {
      expect(entry).not.toContain('*');
      expect(entry).not.toMatch(/\.[cm]?[jt]sx?$/);
      const file = statSync(resolve(root, target), { throwIfNoEntry: false });
      expect(file?.isFile(), `${entry} -> ${target}`).toBe(true);
    }
  });
});

/**
 * Paint's `package.json` `sideEffects` list names the modules a bundler must keep even when nothing uses their
 * exports; it drops any other module whose exports go unused, in production builds only. Every Paint module outside
 * `src/kit` is listed, so CSS, registrations and other top-level code survive. The kit modules stay unlisted, so a
 * Lab page loads only the parts it imports, which is safe only while they declare nothing with top-level effects.
 */
describe('Paint sideEffects', () => {
  const paintRoot = dirname(sourceRoot);
  const { sideEffects } = JSON.parse(readFileSync(join(paintRoot, 'package.json'), 'utf8')) as {
    sideEffects: string[];
  };
  const listed = sideEffectsMatcher(sideEffects);
  const sources = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', 'src'], {
    cwd: paintRoot,
    encoding: 'utf8'
  })
    .split('\0')
    .filter((file) => file && statSync(join(paintRoot, file), { throwIfNoEntry: false })?.isFile());
  const isKitModule = (file: string) => file.startsWith('src/kit/') && file !== 'src/kit/testing.ts';

  it('lists every file under src outside the kit modules, the kit testing adapter included', () => {
    expect(sources.filter((file) => !isKitModule(file) && !listed(file))).toEqual([]);
  });

  it('leaves the kit modules unlisted and free of top-level effects', () => {
    const kit = sources.filter(isKitModule);

    expect(kit.length).toBeGreaterThan(0);
    expect(kit.filter(listed)).toEqual([]);
    expect(kit.flatMap((file) => topLevelEffects(paintRoot, file))).toEqual([]);
  });

  it('lists or keeps free of top-level effects every package module outside src that production code imports', () => {
    const outside = new Set(
      scanSources(sourceRoot)
        .filter((edge) => !isTestFile(edge.from) && edge.to.startsWith('..'))
        .map((edge) => relative(paintRoot, resolve(sourceRoot, edge.to)))
        .filter((file) => !file.startsWith('..'))
    );

    expect(outside.size).toBeGreaterThan(0);
    expect([...outside].filter((file) => !listed(file)).flatMap((file) => topLevelEffects(paintRoot, file))).toEqual(
      []
    );
  });

  it('reads patterns as the bundler does and flags top-level effects', () => {
    const matches = sideEffectsMatcher(['./src/app/**', './src/*.ts', '*.css']);

    expect(
      ['src/app/a/b.tsx', 'src/main.ts', 'src/kit/index.ts', 'src/main.tsx', 'src/kit/theme.css', 'theme.css'].map(
        matches
      )
    ).toEqual([true, true, false, false, true, true]);

    const root = mkdtempSync(join(tmpdir(), 'paint-effects-'));
    try {
      writeFileSync(
        join(root, 'probe.ts'),
        [
          "export { a } from './a';",
          "import { b } from './b';",
          "import type { C } from './c';",
          'export type D = { size: number };',
          'export function e() { return b; }',
          'export const f = Math.floor(2 ** 10 / 3), g = () => f, h = { f, i: [1, `x${f}`] } as const;',
          "import './styles.css';",
          'register(e);',
          'export const j = createStore();',
          'let k = 0;',
          'k += 1;',
          'export class L {}'
        ].join('\n')
      );

      expect(topLevelEffects(root, 'probe.ts')).toEqual([
        "probe.ts:7 import './styles.css';",
        'probe.ts:8 register(e);',
        'probe.ts:9 export const j = createStore();',
        'probe.ts:11 k += 1;',
        'probe.ts:12 export class L {}'
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

/**
 * Paint Lab (`apps/paint-lab`) reaches Paint only through `@app-game/paint/kit`, so Paint can reorganize everything
 * else freely. Lab tests and the Lab Vitest config may also load the `@app-game/paint/kit/testing` adapter. The scan
 * covers every Lab file git tracks or would track: scripts with their static, dynamic, mocked and globbed imports and
 * the paths they build by hand (`import.meta.resolve`, `new URL`, `path.resolve`, `path.join`), CSS `@import`, `url()`,
 * `@value` and `composes`, and HTML `src` and `href` attributes with inline scripts and styles.
 */
describe('Paint Lab boundary', () => {
  it('reaches Paint only through the kit', () => {
    expect(labBoundaryViolations(labReferences())).toEqual([]);
  });

  it('keeps every kit export in use outside Lab tests, with the legacy-only ones in kit/legacyMockups.ts', () => {
    const legacy = join(labRoot, 'legacy');
    const users = [...kitUsers(labProgram(), kitIndex, labScripts())].map(
      ([name, files]) => [name, [...files].filter((file) => !isTestFile(file))] as const
    );

    expect(users.filter(([, files]) => files.length === 0).map(([name]) => name)).toEqual([]);
    expect(
      users
        .filter(([, files]) => files.every((file) => file.startsWith(legacy + sep)))
        .map(([name]) => name)
        .sort()
    ).toEqual(moduleExports(labProgram(), join(sourceRoot, 'kit/legacyMockups.ts')).sort());
  }, 60_000);

  it('keeps every kit/testing export in use by Lab', () => {
    const users = kitUsers(labProgram(), join(sourceRoot, 'kit/testing.ts'), labScripts());

    expect([...users].filter(([, files]) => files.size === 0).map(([name]) => name)).toEqual([]);
  }, 60_000);

  it('rejects other Paint subpaths and relative paths into Paint', () => {
    const script = `
      import { SketchIcon } from '@app-game/paint/kit';
      import { openedTransports } from '@app-game/paint/kit/testing';
      import type { Hsv } from '@app-game/paint/features/color';
      vi.mock('@app-game/paint/testing/features/engine/openPaintTransport');
      void import('../../paint/src/features/session');
      import.meta.resolve('../../paint/vite.config');
      new URL('../../paint/src/kit/index.ts', import.meta.url);
      import { local } from './local';
      import '/../paint/src/main.tsx';
      import.meta.glob(['../layouts/*.json', '../../paint/src/features/*/index.ts']);
      void import(\`../../paint/src/features/\${name}\`);
      vi.mock(\`@app-game/paint/\${path}\`);
      void import(\`./variants/\${name}\`);
      path.join(import.meta.dirname, '../paint/src');
      resolve(root, '..', 'paint', 'scripts');
      import '../node_modules/@app-game/paint/src/main.tsx';
    `;
    const style = `
      @import '../../../paint/src/shared/ui/theme.css';
      @import url("/../paint/src/app/app.css");
      .tile { background: url(../../../paint/public/paper.png); composes: base from '/legacy/base.css'; }
      @value accent from '../../../paint/src/shared/ui/colors.module.css';
    `;
    const page = `<!doctype html>
      <link rel="stylesheet" href="/../paint/src/app/app.css" />
      <script type="module" src="/src/variants/main.tsx"></script>
      <script type="module" src="/@fs/repo/apps/paint/src/main.tsx"></script>
      <script type="module">
        import '../paint/src/main.tsx';
      </script>
      <style>@import '../paint/src/app/app.css';</style>
    `;
    // Only the paths matter, so the probe files need not exist.
    const references = [
      ...['probe.test.ts', 'probe.ts'].flatMap((name) => labFileReferences(`/repo/apps/paint-lab/src/${name}`, script)),
      ...labFileReferences('/repo/apps/paint-lab/src/variants/probe.module.css', style),
      ...labFileReferences('/repo/apps/paint-lab/probe.html', page)
    ];

    expect(labBoundaryViolations(references, '/repo/apps/paint-lab', '/repo/apps/paint')).toEqual([
      'src/probe.test.ts:4 (import) -> @app-game/paint/features/color',
      'src/probe.test.ts:5 (vi.mock) -> @app-game/paint/testing/features/engine/openPaintTransport',
      'src/probe.test.ts:6 (import()) -> ../../paint/src/features/session',
      'src/probe.test.ts:7 (import.meta.resolve) -> ../../paint/vite.config',
      'src/probe.test.ts:8 (new URL) -> ../../paint/src/kit/index.ts',
      'src/probe.test.ts:10 (import) -> /../paint/src/main.tsx',
      'src/probe.test.ts:11 (import.meta.glob) -> ../../paint/src/features/',
      'src/probe.test.ts:12 (import()) -> `../../paint/src/features/${name}`',
      'src/probe.test.ts:13 (vi.mock) -> `@app-game/paint/${path}`',
      'src/probe.test.ts:15 (path.join) -> ../paint/src',
      'src/probe.test.ts:16 (resolve) -> ../paint/scripts',
      'src/probe.test.ts:17 (import) -> ../node_modules/@app-game/paint/src/main.tsx',
      'src/probe.ts:3 (import) -> @app-game/paint/kit/testing',
      'src/probe.ts:4 (import) -> @app-game/paint/features/color',
      'src/probe.ts:5 (vi.mock) -> @app-game/paint/testing/features/engine/openPaintTransport',
      'src/probe.ts:6 (import()) -> ../../paint/src/features/session',
      'src/probe.ts:7 (import.meta.resolve) -> ../../paint/vite.config',
      'src/probe.ts:8 (new URL) -> ../../paint/src/kit/index.ts',
      'src/probe.ts:10 (import) -> /../paint/src/main.tsx',
      'src/probe.ts:11 (import.meta.glob) -> ../../paint/src/features/',
      'src/probe.ts:12 (import()) -> `../../paint/src/features/${name}`',
      'src/probe.ts:13 (vi.mock) -> `@app-game/paint/${path}`',
      'src/probe.ts:15 (path.join) -> ../paint/src',
      'src/probe.ts:16 (resolve) -> ../paint/scripts',
      'src/probe.ts:17 (import) -> ../node_modules/@app-game/paint/src/main.tsx',
      'src/variants/probe.module.css:2 (@import) -> ../../../paint/src/shared/ui/theme.css',
      'src/variants/probe.module.css:3 (@import) -> /../paint/src/app/app.css',
      'src/variants/probe.module.css:4 (url()) -> ../../../paint/public/paper.png',
      'src/variants/probe.module.css:5 (@value) -> ../../../paint/src/shared/ui/colors.module.css',
      'probe.html:2 (href) -> /../paint/src/app/app.css',
      'probe.html:4 (src) -> /@fs/repo/apps/paint/src/main.tsx',
      'probe.html:6 (import) -> ../paint/src/main.tsx',
      'probe.html:8 (@import) -> ../paint/src/app/app.css'
    ]);
  });

  it('finds kit names used through re-exports, namespaces and dynamic imports', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'paint-kit-')));
    try {
      const sources = {
        'kit/index.ts': "export * from './parts';\nexport { unused } from './impl';",
        'kit/parts.ts': "export { alias, type Shape, destructured, member, namespaced, reexported } from './impl';",
        'kit/impl.ts': `
          export const alias = 1, destructured = 2, member = 3, namespaced = 4, reexported = 5;
          export type Shape = { size: number };
          export const unused = 6, local = 7;
        `,
        'lab/reexport.ts': "export { reexported } from 'kit';",
        'lab/uses.ts': `
          import * as kit from 'kit';
          import { alias as renamed } from 'kit';
          import { local } from '../kit/impl';
          type Size = import('kit').Shape['size'];
          void kit.namespaced, renamed, local;
          const { destructured } = await import('kit');
          void import('kit').then((module) => module.member);
        `
      };
      for (const [name, source] of Object.entries(sources)) {
        mkdirSync(dirname(join(root, name)), { recursive: true });
        writeFileSync(join(root, name), source);
      }
      const labFiles = ['lab/reexport.ts', 'lab/uses.ts'].map((name) => join(root, name));
      const program = ts.createProgram(labFiles, {
        module: ts.ModuleKind.ESNext,
        target: ts.ScriptTarget.ES2022,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        paths: { kit: [join(root, 'kit/index.ts')] }
      });

      const users = kitUsers(program, join(root, 'kit/index.ts'), labFiles);
      expect(
        Object.fromEntries([...users].map(([name, files]) => [name, [...files].map((file) => relative(root, file))]))
      ).toEqual({
        alias: ['lab/uses.ts'],
        Shape: ['lab/uses.ts'],
        destructured: ['lab/uses.ts'],
        member: ['lab/uses.ts'],
        namespaced: ['lab/uses.ts'],
        reexported: ['lab/reexport.ts'],
        unused: []
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

/**
 * Deep imports that stay on purpose, keyed `from (kind) -> to` with paths relative to `src/`. Each entry needs a comment
 * saying why the owning feature's index.ts cannot serve it.
 */
const deepImportAllowlist = new Set<string>([
  // Both execution modes import the edit modules directly because the feature indexes also load Solid UI and CSS.
  'features/engine/studioRuntime.ts (import) -> features/fill/fillEdit.ts',
  'features/engine/studioRuntime.ts (import) -> features/frames/framesFeature.ts',
  'features/engine/studioRuntime.ts (import) -> features/gradient/gradientEdit.ts',
  'features/engine/studioRuntime.ts (import) -> features/local-undo/localUndoEdit.ts',
  'features/engine/studioRuntime.ts (import) -> features/selection/selectionEdit.ts',
  'features/engine/studioRuntime.ts (import) -> features/transform/transformEdit.ts',

  // jsdom has no WebGPU or OffscreenCanvas, so these tests replace the engine's transport module, which
  // `createPaintEngine` imports internally; mocking the engine's index.ts would not reach that import. Their types
  // come from the index.
  'features/layer-thumbnails/createLayerThumbnails.test.tsx (vi.mock) -> features/engine/openPaintTransport.ts',
  'features/session/engineAssembly.test.tsx (vi.mock) -> features/engine/openPaintTransport.ts',
  // The Paint Lab Vitest adapter gives every Lab test the same fake transport.
  'kit/testing.ts (vi.mock) -> features/engine/openPaintTransport.ts',
  'variants/lego/LegoStudio.test.tsx (vi.mock) -> features/engine/openPaintTransport.ts',
  'variants/lego/debug/legoDebug.test.tsx (vi.mock) -> features/engine/openPaintTransport.ts',
  'variants/lego/debug/semanticTree.test.tsx (vi.mock) -> features/engine/openPaintTransport.ts',
  'variants/lego/sessionFeatures.test.tsx (vi.mock) -> features/engine/openPaintTransport.ts'
]);

const sourceRoot = dirname(fileURLToPath(import.meta.url));
const packageRoots = ['..', '../../../packages/paint-core', '../../../packages/paint-gpu'].map((path) =>
  resolve(sourceRoot, path)
);

/** One module reference between two source files, with paths relative to `src/`. */
type Edge = {
  from: string;
  to: string;
  line: number;
  /** Syntax or Vitest call that creates the dependency. */
  kind: string;
  /** True when the reference erases at compile time. */
  typeOnly: boolean;
};

/** Resolves references from Paint source files, including ambient declarations. */
function scanSources(root: string) {
  const manifest = readManifest(dirname(root));
  const files = readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter((file) => /\.(ts|tsx)$/.test(file))
    .map((file) => join(root, file));
  const edges: Edge[] = [];

  for (const file of files) {
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);

    for (const reference of moduleReferences(source)) {
      const target = resolveModule(root, manifest, file, reference.specifier);

      if (!target) {
        continue;
      }

      edges.push({
        from: relative(root, file),
        to: relative(root, target),
        line: source.getLineAndCharacterOfPosition(reference.position).line + 1,
        kind: reference.kind,
        typeOnly: source.isDeclarationFile || reference.typeOnly
      });
    }
  }

  return edges;
}

/**
 * PaintSession omits the raw controllers. Prevent a host from acquiring them separately by resolving imported
 * declarations, including aliases and namespace access, to their owner.
 */
function rawHostCapabilities() {
  const lab = labRoot;
  const program = labProgram();
  const files = program.getRootFileNames().filter((file) => file !== kitIndex);
  const checker = program.getTypeChecker();
  const privateFactories = new Map([
    ['createPaintEngine', 'features/engine/createPaintEngine.ts'],
    ['createEngineConnection', 'features/engine/createEngineConnection.ts'],
    ['openPaintTransport', 'features/engine/openPaintTransport.ts'],
    ['createEditGate', 'features/session/createEditGate.ts']
  ]);
  const violations: string[] = [];

  for (const file of files) {
    const source = program.getSourceFile(file);
    if (!source) {
      continue;
    }

    const inLab = file.startsWith(lab + sep);
    const isTest =
      /\.test\.[cm]?tsx?$/.test(file) || moduleReferences(source).some(({ specifier }) => testRunners.has(specifier));
    if (isTest && !inLab) {
      continue;
    }

    visit(source);

    function visit(node: ts.Node) {
      if (ts.isIdentifier(node) || (ts.isStringLiteralLike(node) && ts.isElementAccessExpression(node.parent))) {
        let symbol = checker.getSymbolAtLocation(node);
        if (symbol && symbol.flags & ts.SymbolFlags.Alias) {
          symbol = checker.getAliasedSymbol(symbol);
        }

        if (symbol) {
          const name = symbol.getName();
          const owner = privateFactories.get(name);
          if (
            owner &&
            !isTest &&
            symbol.declarations?.some(
              (declaration) => declaration.getSourceFile().fileName === resolve(sourceRoot, owner)
            )
          ) {
            const line = source!.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
            violations.push(`${relative(sourceRoot, file)}:${line} ${node.getText(source)}`);
          }
        }
      }

      ts.forEachChild(node, visit);
    }
  }

  return violations;
}

/** Finds static, type, dynamic and mocked module paths in one source file. */
function moduleReferences(source: ts.SourceFile) {
  const references = source.referencedFiles.map((ref) => ({
    position: ref.pos,
    specifier: ref.fileName,
    kind: 'reference path',
    typeOnly: true
  }));

  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      references.push({
        position: node.getStart(source),
        specifier: node.moduleSpecifier.text,
        kind: 'import',
        typeOnly: isTypeOnlyImport(node.importClause)
      });
    }

    if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      const specifier = node.moduleReference.expression;
      if (ts.isStringLiteral(specifier)) {
        references.push({
          position: node.getStart(source),
          specifier: specifier.text,
          kind: 'import = require',
          typeOnly: node.isTypeOnly
        });
      }
    }

    if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.exportClause;
      const typeOnly =
        node.isTypeOnly ||
        (clause !== undefined &&
          ts.isNamedExports(clause) &&
          clause.elements.length > 0 &&
          clause.elements.every((element) => element.isTypeOnly));
      references.push({
        position: node.getStart(source),
        specifier: node.moduleSpecifier.text,
        kind: 'export',
        typeOnly
      });
    }

    if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
      references.push({
        position: node.getStart(source),
        specifier: node.argument.literal.text,
        kind: 'import type',
        typeOnly: true
      });
    }

    if (ts.isCallExpression(node)) {
      const [first] = node.arguments;
      const callee = node.expression.getText(source);

      if (first && ts.isStringLiteralLike(first)) {
        const kind = node.expression.kind === ts.SyntaxKind.ImportKeyword ? 'import()' : callee;
        if (
          kind === 'require' ||
          kind === 'import()' ||
          /^vi\.(mock|doMock|unmock|importActual|importMock)$/.test(kind)
        ) {
          references.push({ position: node.getStart(source), specifier: first.text, kind, typeOnly: false });
        }
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(source);

  return references;
}

function isTypeOnlyImport(clause: ts.ImportClause | undefined) {
  if (!clause) {
    return false;
  }

  if (clause.isTypeOnly) {
    return true;
  }

  const bindings = clause.namedBindings;

  return (
    !clause.name &&
    bindings !== undefined &&
    ts.isNamedImports(bindings) &&
    bindings.elements.length > 0 &&
    bindings.elements.every((element) => element.isTypeOnly)
  );
}

/** Vite root and self-package paths share the same extension and directory resolution as relative references. */
function resolveModule(root: string, manifest: ReturnType<typeof readManifest>, from: string, specifier: string) {
  const path = specifier.split('?')[0]!;
  let base: string;
  if (path.startsWith('.')) {
    base = resolve(dirname(from), path);
  } else if (path.startsWith('/src/')) {
    base = resolve(root, path.slice('/src/'.length));
  } else if (path.startsWith(manifest.name + '/')) {
    const subpath = path.slice(manifest.name.length + 1);
    const target = manifest.exports['./' + subpath];
    // Even a private feature path omitted from the export map is a boundary violation.
    base = target ? resolve(dirname(root), target) : resolve(root, subpath);
  } else {
    return undefined;
  }

  const resolved = ts.resolveModuleName(base, from, { moduleResolution: ts.ModuleResolutionKind.Bundler }, ts.sys);
  // Vite can import assets such as CSS modules directly.
  return (
    resolved.resolvedModule?.resolvedFileName ??
    (statSync(base, { throwIfNoEntry: false })?.isFile() ? base : undefined)
  );
}

function readManifest(root: string) {
  return JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
    name: string;
    exports: Record<string, string>;
  };
}

/**
 * Maps each `@app-game/paint*` specifier to the production files that reference it (absolute paths), including new
 * workspace sources. Tests, test helpers (files importing a test runner), scripts and build outputs do not count.
 */
function productionImports(workspace: string) {
  const importers = new Map<string, Set<string>>();
  const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    cwd: workspace,
    encoding: 'utf8'
  });
  for (const file of files.split('\0')) {
    if (
      !/\.[cm]?[jt]sx?$/.test(file) ||
      /(?:^|\/)(?:tests?|testing|scripts|__tests__|__mocks__|fixtures)\/|\.(?:test|spec)\.|(?:^|\/)(?:vitest|playwright)\./.test(
        file
      )
    ) {
      continue;
    }

    const path = join(workspace, file);
    if (!statSync(path, { throwIfNoEntry: false })?.isFile()) {
      continue;
    }

    const source = readFileSync(path, 'utf8');
    if (!source.includes('@app-game/paint')) {
      continue;
    }

    const references = moduleReferences(ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true));
    if (references.some(({ specifier }) => testRunners.has(specifier))) {
      continue;
    }

    for (const reference of references) {
      if (reference.kind.startsWith('vi.')) {
        continue;
      }

      const specifier = reference.specifier.split('?')[0]!;
      const set = importers.get(specifier) ?? new Set<string>();
      set.add(path);
      importers.set(specifier, set);
    }
  }
  return importers;
}

const testRunners = new Set(['vitest', '@playwright/test', 'node:test']);

/** True for an export entry or specifier with a `testing` path segment, such as `./testing/x` or `./kit/testing`. */
function isTestingEntry(entry: string) {
  return /\/testing(?:\/|$)/.test(entry);
}

/**
 * Tests package-relative paths against `sideEffects` globs the way Rolldown, Rollup and webpack read them: relative
 * to the package, with a pattern that has no `/` matching a file name in any folder.
 */
function sideEffectsMatcher(patterns: string[]) {
  const expressions = patterns.map((pattern) => {
    const glob = pattern.includes('/') ? pattern.replace(/^\.\//, '') : `**/${pattern}`;
    const source = glob
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\*\*\/|\*\*|\*|\?/g, (token) =>
        token === '**/' ? '(?:.*/)?' : token === '**' ? '.*' : token === '*' ? '[^/]*' : '[^/]'
      );

    return new RegExp(`^${source}$`);
  });

  return (file: string) => expressions.some((expression) => expression.test(file));
}

/**
 * Top-level statements of a module that may run code with effects when it loads, as `file:line` and the statement's first line. Imports
 * that bind names, re-exports, type and function declarations, and variables initialized with effect-free
 * expressions (see {@link isEffectFree}) pass; bare imports, calls, assignments and classes do not.
 */
function topLevelEffects(root: string, file: string) {
  const source = ts.createSourceFile(file, readFileSync(join(root, file), 'utf8'), ts.ScriptTarget.Latest, true);

  return source.statements
    .filter((statement) => {
      if (ts.isImportDeclaration(statement)) {
        return statement.importClause === undefined;
      }

      if (ts.isVariableStatement(statement)) {
        return !statement.declarationList.declarations.every(
          (declaration) =>
            ts.isIdentifier(declaration.name) && (!declaration.initializer || isEffectFree(declaration.initializer))
        );
      }

      return !(
        ts.isExportDeclaration(statement) ||
        ts.isTypeAliasDeclaration(statement) ||
        ts.isInterfaceDeclaration(statement) ||
        ts.isFunctionDeclaration(statement)
      );
    })
    .map(
      (statement) =>
        `${file}:${source.getLineAndCharacterOfPosition(statement.getStart(source)).line + 1} ${statement.getText(source).split('\n')[0]}`
    );
}

/** Literals, names, functions, arithmetic, object and array literals of those, and `Math` reads and calls. */
function isEffectFree(node: ts.Expression): boolean {
  if (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isTypeAssertionExpression(node)
  ) {
    return isEffectFree(node.expression);
  }

  if (
    ts.isLiteralExpression(node) ||
    ts.isIdentifier(node) ||
    ts.isArrowFunction(node) ||
    ts.isFunctionExpression(node) ||
    [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.NullKeyword].includes(node.kind)
  ) {
    return true;
  }

  if (ts.isPrefixUnaryExpression(node)) {
    return (
      node.operator !== ts.SyntaxKind.PlusPlusToken &&
      node.operator !== ts.SyntaxKind.MinusMinusToken &&
      isEffectFree(node.operand)
    );
  }

  if (ts.isBinaryExpression(node)) {
    const operator = node.operatorToken.kind;
    const assigns = operator >= ts.SyntaxKind.FirstAssignment && operator <= ts.SyntaxKind.LastAssignment;

    return !assigns && isEffectFree(node.left) && isEffectFree(node.right);
  }

  if (ts.isConditionalExpression(node)) {
    return [node.condition, node.whenTrue, node.whenFalse].every(isEffectFree);
  }

  if (ts.isTemplateExpression(node)) {
    return node.templateSpans.every((span) => isEffectFree(span.expression));
  }

  if (ts.isArrayLiteralExpression(node)) {
    return node.elements.every((element) => !ts.isSpreadElement(element) && isEffectFree(element));
  }

  if (ts.isObjectLiteralExpression(node)) {
    return node.properties.every(
      (property) =>
        ts.isShorthandPropertyAssignment(property) ||
        ts.isMethodDeclaration(property) ||
        (ts.isPropertyAssignment(property) &&
          !ts.isComputedPropertyName(property.name) &&
          isEffectFree(property.initializer))
    );
  }

  if (ts.isPropertyAccessExpression(node)) {
    return node.expression.getText() === 'Math';
  }

  if (ts.isCallExpression(node)) {
    return /^Math\.\w+$/.test(node.expression.getText()) && node.arguments.every(isEffectFree);
  }

  return false;
}

const labRoot = resolve(sourceRoot, '../../paint-lab');
const kitIndex = join(sourceRoot, 'kit/index.ts');

/** Every Lab file git tracks or would track (untracked but not ignored), as absolute paths. */
function labFiles() {
  return execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    cwd: labRoot,
    encoding: 'utf8'
  })
    .split('\0')
    .filter(Boolean)
    .map((file) => join(labRoot, file))
    .filter((file) => statSync(file, { throwIfNoEntry: false })?.isFile());
}

/** Lab TypeScript sources, the files a type checker can follow into the kit. */
function labScripts() {
  return labFiles().filter((file) => /\.[cm]?tsx?$/.test(file));
}

let sharedLabProgram: ts.Program | undefined;

/** One program over Paint's production variants, every Lab TypeScript file and the kit, built on first use. */
function labProgram() {
  if (!sharedLabProgram) {
    const variants = resolve(sourceRoot, 'variants');
    const files = readdirSync(variants, { recursive: true, encoding: 'utf8' })
      .filter((file) => /\.[cm]?tsx?$/.test(file) && !/\.test\.[cm]?tsx?$/.test(file))
      .map((file) => join(variants, file));
    const config = ts.readConfigFile(resolve(sourceRoot, '../tsconfig.json'), ts.sys.readFile);
    const { options } = ts.parseJsonConfigFileContent(config.config, ts.sys, dirname(sourceRoot));

    sharedLabProgram = ts.createProgram([...files, ...labScripts(), kitIndex], options);
  }

  return sharedLabProgram;
}

/** Every path in every Lab file. */
function labReferences() {
  return labFiles().flatMap((file) => labFileReferences(file, readFileSync(file, 'utf8')));
}

/** A path one Lab file names. */
type LabReference = {
  file: string;
  line: number;
  /** Syntax that names the path, such as `import`, `vi.mock`, `@import` or `href`. */
  kind: string;
  specifier: string;
  /**
   * How the specifier resolves. `module`: a bare package, a path relative to the file, or a Vite path that starts
   * with `/` (the Lab root or the file system). `cwd`: a Node path built by hand, relative to the file or to the Lab
   * root where Lab scripts run. `computed`: an `import()` or mock whose path is an expression, shown as written.
   */
  base: 'module' | 'cwd' | 'computed';
};

/**
 * The paths one Lab file names, by file type: script module references plus paths built by hand, CSS references,
 * and HTML `src`/`href` attributes with inline scripts and styles. Other files name none.
 */
function labFileReferences(file: string, text: string): LabReference[] {
  if (/\.[cm]?[jt]sx?$/.test(file)) {
    return scriptReferences(file, text);
  }

  if (file.endsWith('.css')) {
    return styleReferences(file, text);
  }

  if (file.endsWith('.html')) {
    return pageReferences(file, text);
  }

  return [];
}

/**
 * Module references of a script, plus `import.meta.glob` patterns (up to their first wildcard), computed `import()`
 * and mock paths, and the paths config files and scripts resolve by hand: `import.meta.resolve(...)`,
 * `new URL(..., import.meta.url)` and `resolve`/`join` calls whose arguments after the first are literals.
 */
function scriptReferences(file: string, text: string) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const found: Omit<LabReference, 'file' | 'line'>[] = [];
  const positions: number[] = [];
  const add = (node: ts.Node, specifier: string, kind: string, base: LabReference['base']) => {
    found.push({ specifier, kind, base });
    positions.push(node.getStart(source));
  };

  for (const reference of moduleReferences(source)) {
    found.push({ specifier: reference.specifier, kind: reference.kind, base: 'module' });
    positions.push(reference.position);
  }

  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const args = [...(node.arguments ?? [])];
      const [first, second] = args;
      const callee = node.expression.getText(source);
      const kind = node.expression.kind === ts.SyntaxKind.ImportKeyword ? 'import()' : callee;

      if (ts.isCallExpression(node) && callee === 'import.meta.resolve' && first && ts.isStringLiteralLike(first)) {
        add(node, first.text, callee, 'module');
      }

      if (ts.isNewExpression(node) && callee === 'URL' && first && ts.isStringLiteralLike(first)) {
        if (second?.getText(source) === 'import.meta.url') {
          add(node, first.text, 'new URL', 'module');
        }
      }

      if (ts.isCallExpression(node) && callee === 'import.meta.glob' && first) {
        const patterns = ts.isArrayLiteralExpression(first) ? first.elements : [first];

        for (const pattern of patterns) {
          if (ts.isStringLiteralLike(pattern) && !pattern.text.startsWith('!')) {
            add(node, pattern.text.replace(/[*?{[].*$/, ''), callee, 'module');
          }
        }
      }

      const dynamic =
        kind === 'import()' || kind === 'require' || /^vi\.(mock|doMock|unmock|importActual|importMock)$/.test(kind);
      if (dynamic && first && !ts.isStringLiteralLike(first) && !isImportCall(first)) {
        add(node, first.getText(source), kind, 'computed');
      }

      const parts = args.slice(1);
      if (
        ts.isCallExpression(node) &&
        /^(?:path\.|posix\.|path\.posix\.)?(?:resolve|join)$/.test(callee) &&
        first &&
        parts.every(ts.isStringLiteralLike)
      ) {
        const literals = (ts.isStringLiteralLike(first) ? [first, ...parts] : parts).map((part) => part.text);

        if (literals.length > 0) {
          add(node, join(...literals), callee, 'cwd');
        }
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(source);

  return found
    .map((reference, index) => ({
      ...reference,
      file,
      line: source.getLineAndCharacterOfPosition(positions[index]!).line + 1
    }))
    .sort((a, b) => a.line - b.line);
}

/** `vi.mock(import('…'))` names its path through the inner `import()`, which the module scan already lists. */
function isImportCall(node: ts.Node) {
  return ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword;
}

/** CSS `@import` (bare or `url()`), other `url()` values, and CSS Modules `@value … from` and `composes: … from`. */
function styleReferences(file: string, text: string): LabReference[] {
  const patterns: [string, RegExp][] = [
    ['@import', /@import\s+(?:url\(\s*)?["']?([^"')\s;]+)/g],
    ['url()', /(?<!@import\s+)\burl\(\s*["']?([^"')\s]+)/g],
    ['@value', /@value\s[^;]*?\bfrom\s+["']([^"']+)["']/g],
    ['composes', /\bcomposes\s*:[^;]*?\bfrom\s+["']([^"']+)["']/g]
  ];

  return patterns
    .flatMap(([kind, pattern]) =>
      [...text.matchAll(pattern)].map((match) => ({
        file,
        line: lineAt(text, match.index),
        kind,
        specifier: match[1]!,
        base: 'module' as const
      }))
    )
    .sort((a, b) => a.line - b.line);
}

/**
 * HTML `src` and `href` attributes, plus the references of inline scripts and styles. Each inline block is scanned
 * with the markup before it blanked out, so line numbers match the page.
 */
function pageReferences(file: string, text: string): LabReference[] {
  const attributes = [...text.matchAll(/\s(src|href)\s*=\s*["']([^"']+)["']/g)].map((match) => ({
    file,
    line: lineAt(text, match.index),
    kind: match[1]!,
    specifier: match[2]!,
    base: 'module' as const
  }));
  const blank = (end: number) => text.slice(0, end).replace(/[^\n]/g, ' ');
  const scripts = [...text.matchAll(/(<script\b[^>]*>)([\s\S]*?)<\/script>/g)].flatMap((match) =>
    scriptReferences(`${file}.ts`, blank(match.index + match[1]!.length) + match[2]).map((reference) => ({
      ...reference,
      file
    }))
  );
  const styles = [...text.matchAll(/(<style\b[^>]*>)([\s\S]*?)<\/style>/g)].flatMap((match) =>
    styleReferences(file, blank(match.index + match[1]!.length) + match[2])
  );

  return [...attributes, ...scripts, ...styles].sort((a, b) => a.line - b.line);
}

function lineAt(text: string, index: number) {
  return text.slice(0, index).split('\n').length;
}

/**
 * Lists Lab references that bypass the kit: any `@app-game/paint` specifier other than `@app-game/paint/kit`, the
 * testing adapter outside tests and the Vitest config, any path that lands in Paint (directly, through Lab's
 * `node_modules` link, from the Lab root as Vite resolves a leading `/`, or through `/@fs/`), and any computed
 * `import()` or mock path that mentions Paint.
 */
function labBoundaryViolations(references: LabReference[], lab = labRoot, paint = dirname(sourceRoot)) {
  const paintRoot = realPath(paint);

  return references
    .filter(({ file, specifier, base }) => {
      if (base === 'computed') {
        return /\bpaint\b(?!-)/.test(specifier);
      }

      const path = specifier.split('?')[0]!.replace(/^~/, '');

      if (path === '@app-game/paint/kit') {
        return false;
      }

      if (path === '@app-game/paint/kit/testing') {
        return !isTestFile(file) && relative(lab, file) !== 'vitest.config.ts';
      }

      if (path === '@app-game/paint' || path.startsWith('@app-game/paint/')) {
        return true;
      }

      return pathTargets(path, file, base, lab).some((target) => {
        const real = realPath(target);

        return (
          real === paintRoot ||
          real.startsWith(paintRoot + sep) ||
          /\/node_modules\/@app-game\/paint(?:\/|$)/.test(real)
        );
      });
    })
    .map(({ file, line, kind, specifier }) => `${relative(lab, file)}:${line} (${kind}) -> ${specifier}`);
}

/** The files a path may name, by how it resolves (see {@link LabReference}); none for a bare package specifier. */
function pathTargets(path: string, file: string, base: LabReference['base'], lab: string) {
  if (path.startsWith('/@fs/')) {
    return [path.slice('/@fs'.length)];
  }

  if (path.startsWith('/')) {
    return base === 'module' ? [path, join(lab, path)] : [path];
  }

  if (base === 'cwd') {
    return [resolve(dirname(file), path), resolve(lab, path)];
  }

  return path.startsWith('.') ? [resolve(dirname(file), path)] : [];
}

function isTestFile(file: string) {
  return /\.test\.[cm]?[jt]sx?$/.test(file);
}

/** Resolves symbolic links in the longest existing prefix of `path`, so a link into Paint counts as Paint. */
function realPath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    const parent = dirname(path);

    return parent === path ? path : join(realPath(parent), basename(path));
  }
}

/**
 * Maps each name the module `kit` exports to the given files that use it through the kit: named, namespace and
 * dynamic imports, re-exports, `import('…')` types and members destructured from `import()`. A symbol that reaches a
 * file another way, such as a paint-core type the kit also re-exports, does not count.
 */
function kitUsers(program: ts.Program, kit: string, files: string[]) {
  const checker = program.getTypeChecker();
  const exports = new Map(
    checker.getExportsOfModule(moduleSymbol(program, kit)).map((symbol) => [symbol, symbol.name])
  );
  const users = new Map([...exports.values()].map((name) => [name, new Set<string>()]));
  const kitName = (symbol: ts.Symbol | undefined) => {
    for (let current = symbol; current; ) {
      const name = exports.get(current);
      if (name) {
        return name;
      }

      current = current.flags & ts.SymbolFlags.Alias ? checker.getImmediateAliasedSymbol(current) : undefined;
    }

    return undefined;
  };
  // `const { name } = await import('kit')` binds a local; the kit export is the property of the module's type.
  const destructured = (node: ts.Identifier) => {
    const element = node.parent;

    if (
      ts.isBindingElement(element) &&
      ts.isObjectBindingPattern(element.parent) &&
      (element.propertyName ?? element.name) === node
    ) {
      return checker.getTypeAtLocation(element.parent).getProperty(node.text);
    }

    return undefined;
  };

  for (const file of files) {
    const source = program.getSourceFile(file);
    if (!source) {
      throw new Error(`${file} is not in the program`);
    }

    const visit = (node: ts.Node) => {
      if (ts.isIdentifier(node)) {
        const name = kitName(checker.getSymbolAtLocation(node)) ?? kitName(destructured(node));

        if (name) {
          users.get(name)!.add(file);
        }
      }

      ts.forEachChild(node, visit);
    };

    visit(source);
  }

  return users;
}

/** Names one module of the program exports, as a type checker resolves them (`export *` included). */
function moduleExports(program: ts.Program, file: string) {
  return program
    .getTypeChecker()
    .getExportsOfModule(moduleSymbol(program, file))
    .map((symbol) => symbol.name);
}

function moduleSymbol(program: ts.Program, file: string) {
  const source = program.getSourceFile(file);
  const symbol = source && program.getTypeChecker().getSymbolAtLocation(source);
  if (!symbol) {
    throw new Error(`${file} is not a module of the program`);
  }

  return symbol;
}

function exceptionKey(edge: Edge) {
  return `${edge.from} (${edge.kind}) -> ${edge.to}`;
}

function isForbiddenImport(edge: Edge) {
  return isDeepFeatureImport(edge) && !deepImportAllowlist.has(exceptionKey(edge));
}

/** The unit a file belongs to: `features/<name>`, `variants/<name>`, or the top-level folder or file. */
function ownerOf(file: string) {
  const [folder = '', name] = file.split('/');

  if ((folder === 'features' || folder === 'variants') && name) {
    return `${folder}/${name}`;
  }

  return folder;
}

function isFeatureIndex(file: string) {
  return /^features\/[^/]+\/index\.ts$/.test(file);
}

function isDeepFeatureImport(edge: Edge) {
  return edge.to.startsWith('features/') && ownerOf(edge.from) !== ownerOf(edge.to) && !isFeatureIndex(edge.to);
}

/** Lists each group of owners that reach each other through imports (a strongly connected component). */
function ownerCycles(edges: Edge[]) {
  const next = new Map<string, Set<string>>();

  for (const edge of edges) {
    const from = ownerOf(edge.from);
    const to = ownerOf(edge.to);

    if (from !== to) {
      next.set(from, (next.get(from) ?? new Set()).add(to));
    }
  }

  return stronglyConnected(next)
    .filter((group) => group.length > 1)
    .map((group) => group.sort().join(' <-> '))
    .sort();
}

/** Tarjan's algorithm over the owner graph. */
function stronglyConnected(next: Map<string, Set<string>>) {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const groups: string[][] = [];

  const connect = (node: string) => {
    index.set(node, index.size);
    low.set(node, index.get(node)!);
    stack.push(node);
    onStack.add(node);

    for (const target of next.get(node) ?? []) {
      if (!index.has(target)) {
        connect(target);
        low.set(node, Math.min(low.get(node)!, low.get(target)!));
      } else if (onStack.has(target)) {
        low.set(node, Math.min(low.get(node)!, index.get(target)!));
      }
    }

    if (low.get(node) === index.get(node)) {
      const group: string[] = [];
      let member: string;

      do {
        member = stack.pop()!;
        onStack.delete(member);
        group.push(member);
      } while (member !== node);

      groups.push(group);
    }
  };

  for (const node of [...next.keys()].sort()) {
    if (!index.has(node)) {
      connect(node);
    }
  }

  return groups;
}
