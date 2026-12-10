import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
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
 * Paint Lab (`apps/paint-lab`) reaches Paint only through `@app-game/paint/kit`, so Paint can reorganize everything
 * else freely. Lab tests and the Lab Vitest config may also load the `@app-game/paint/kit/testing` adapter. The scan
 * covers Lab sources, legacy mockups, tests and config files, including dynamic imports, mocks and
 * `import.meta.resolve` or `new URL` paths.
 */
describe('Paint Lab boundary', () => {
  it('reaches Paint only through the kit', () => {
    expect(labBoundaryViolations(labReferences())).toEqual([]);
  });

  it('keeps every kit export in use by Lab', () => {
    const imported = new Set(
      labReferences()
        .filter((reference) => reference.specifier === '@app-game/paint/kit')
        .flatMap((reference) => reference.names)
    );

    expect(kitExports().filter((name) => !imported.has(name))).toEqual([]);
  });

  it('rejects other Paint subpaths and relative paths into Paint', () => {
    const text = `
      import { SketchIcon } from '@app-game/paint/kit';
      import { openedTransports } from '@app-game/paint/kit/testing';
      import type { Hsv } from '@app-game/paint/features/color';
      vi.mock('@app-game/paint/testing/features/engine/openPaintTransport');
      void import('../../paint/src/features/session');
      import.meta.resolve('../../paint/recordingBridge');
      new URL('../../paint/src/kit/index.ts', import.meta.url);
      import { local } from './local';
    `;
    // Only the paths matter, so the probe files need not exist.
    const references = ['probe.test.ts', 'probe.ts'].flatMap((name) =>
      labFileReferences(ts.createSourceFile(`/repo/apps/paint-lab/src/${name}`, text, ts.ScriptTarget.Latest, true))
    );

    expect(labBoundaryViolations(references, '/repo/apps/paint-lab', '/repo/apps/paint')).toEqual([
      'src/probe.test.ts:4 (import) -> @app-game/paint/features/color',
      'src/probe.test.ts:5 (vi.mock) -> @app-game/paint/testing/features/engine/openPaintTransport',
      'src/probe.test.ts:6 (import()) -> ../../paint/src/features/session',
      'src/probe.test.ts:7 (import.meta.resolve) -> ../../paint/recordingBridge',
      'src/probe.test.ts:8 (new URL) -> ../../paint/src/kit/index.ts',
      'src/probe.ts:3 (import) -> @app-game/paint/kit/testing',
      'src/probe.ts:4 (import) -> @app-game/paint/features/color',
      'src/probe.ts:5 (vi.mock) -> @app-game/paint/testing/features/engine/openPaintTransport',
      'src/probe.ts:6 (import()) -> ../../paint/src/features/session',
      'src/probe.ts:7 (import.meta.resolve) -> ../../paint/recordingBridge',
      'src/probe.ts:8 (new URL) -> ../../paint/src/kit/index.ts'
    ]);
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
  const lab = resolve(sourceRoot, '../../paint-lab');
  const labRoots = ['src', 'legacy'].map((folder) => join(lab, folder));
  const files = [resolve(sourceRoot, 'variants'), ...labRoots].flatMap((root) =>
    readdirSync(root, { recursive: true, encoding: 'utf8' })
      .filter((file) => /\.[cm]?tsx?$/.test(file) && (labRoots.includes(root) || !/\.test\.[cm]?tsx?$/.test(file)))
      .map((file) => join(root, file))
  );
  const config = ts.readConfigFile(resolve(sourceRoot, '../tsconfig.json'), ts.sys.readFile);
  const { options } = ts.parseJsonConfigFileContent(config.config, ts.sys, dirname(sourceRoot));
  const program = ts.createProgram(files, options);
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

const labRoot = resolve(sourceRoot, '../../paint-lab');

/** Lab source, legacy mockup, test and config files, with every module path they name. */
function labReferences() {
  const sources = ['src', 'legacy', 'tests']
    .flatMap((folder) =>
      readdirSync(join(labRoot, folder), { recursive: true, encoding: 'utf8' }).map((file) =>
        join(labRoot, folder, file)
      )
    )
    .concat(readdirSync(labRoot).map((file) => join(labRoot, file)))
    .filter((file) => /\.[cm]?[jt]sx?$/.test(file) && statSync(file).isFile());

  return sources.flatMap((file) =>
    labFileReferences(ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true))
  );
}

/**
 * Module references of one Lab file, plus the paths config files resolve by hand (`import.meta.resolve(...)` and
 * `new URL(..., import.meta.url)`), each with the names it imports.
 */
function labFileReferences(source: ts.SourceFile) {
  const references = moduleReferences(source).map((reference) => ({ ...reference, names: [] as string[] }));
  const imports = source.statements.filter(ts.isImportDeclaration);

  for (const reference of references) {
    const declaration = imports.find((node) => node.getStart(source) === reference.position);
    const bindings = declaration?.importClause?.namedBindings;

    if (bindings && ts.isNamedImports(bindings)) {
      reference.names = bindings.elements.map((element) => (element.propertyName ?? element.name).text);
    }
  }

  const visit = (node: ts.Node) => {
    const [first, second] = ts.isCallExpression(node) || ts.isNewExpression(node) ? (node.arguments ?? []) : [];
    const callee = ts.isCallExpression(node) || ts.isNewExpression(node) ? node.expression.getText(source) : '';
    const kind =
      ts.isCallExpression(node) && callee === 'import.meta.resolve'
        ? 'import.meta.resolve'
        : ts.isNewExpression(node) && callee === 'URL' && second?.getText(source) === 'import.meta.url'
          ? 'new URL'
          : undefined;

    if (kind && first && ts.isStringLiteralLike(first)) {
      references.push({ position: node.getStart(source), specifier: first.text, kind, typeOnly: false, names: [] });
    }

    ts.forEachChild(node, visit);
  };

  visit(source);

  return references.map((reference) => ({
    ...reference,
    file: source.fileName,
    line: source.getLineAndCharacterOfPosition(reference.position).line + 1
  }));
}

/**
 * Lists Lab references that bypass the kit: any `@app-game/paint` specifier other than `@app-game/paint/kit`, the
 * testing adapter outside tests and the Vitest config, and any relative or absolute path that lands in Paint.
 */
function labBoundaryViolations(
  references: ReturnType<typeof labFileReferences>,
  lab = labRoot,
  paint = dirname(sourceRoot)
) {
  return references
    .filter(({ file, specifier }) => {
      const path = specifier.split('?')[0]!;

      if (path === '@app-game/paint/kit') {
        return false;
      }

      if (path === '@app-game/paint/kit/testing') {
        return !/\.test\.[cm]?[jt]sx?$/.test(file) && relative(lab, file) !== 'vitest.config.ts';
      }

      if (path === '@app-game/paint' || path.startsWith('@app-game/paint/')) {
        return true;
      }

      if (!path.startsWith('.') && !path.startsWith('/')) {
        return false;
      }

      const target = path.startsWith('.') ? resolve(dirname(file), path) : path;

      return target === paint || target.startsWith(paint + sep);
    })
    .map(({ file, line, kind, specifier }) => `${relative(lab, file)}:${line} (${kind}) -> ${specifier}`);
}

/** Names the kit exports to Lab, read from the kit modules' export lists. */
function kitExports() {
  const kit = join(sourceRoot, 'kit');

  return readdirSync(kit)
    .filter((file) => file !== 'index.ts' && file !== 'testing.ts' && file.endsWith('.ts'))
    .flatMap((file) => {
      const source = ts.createSourceFile(file, readFileSync(join(kit, file), 'utf8'), ts.ScriptTarget.Latest, true);

      return source.statements.flatMap((statement) => {
        if (ts.isExportDeclaration(statement) && statement.exportClause && ts.isNamedExports(statement.exportClause)) {
          return statement.exportClause.elements.map((element) => element.name.text);
        }

        if (ts.isFunctionDeclaration(statement) && statement.name) {
          return [statement.name.text];
        }

        return [];
      });
    })
    .sort();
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
