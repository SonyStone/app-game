import { readFileSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { expect, it } from 'vitest';

it('keeps source and test imports inside the package and uses Paint-owned GPU utilities', () => {
  const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
  const manifest = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
  const dependencies = new Set(Object.keys(manifest.dependencies));
  // Tests may also use dev dependencies and Node built-ins, but never another workspace package they do not declare.
  const testDependencies = new Set([...dependencies, ...Object.keys(manifest.devDependencies ?? {})]);
  const src = resolve(root, 'src');
  const files = ts.sys.readDirectory(root, ['.ts', '.tsx'], undefined, ['src/**/*', 'tests/**/*']);
  for (const file of files) {
    const name = relative(root, file);
    const test = name.startsWith('tests/') || /\.(test|spec)\.tsx?$/.test(name);
    const source = readFileSync(file, 'utf8');
    const { importedFiles, referencedFiles } = ts.preProcessFile(source, true, true);
    const imports = [...importedFiles, ...referencedFiles];
    for (const { fileName: specifier } of imports) {
      expect(abrGpuModules.has(specifier), `${name}: import ${specifier.split('/').at(-1)} from paint-gpu`).toBe(false);

      if (specifier.startsWith('.')) {
        const boundary = test ? root : src;
        expect(resolve(dirname(file), specifier).startsWith(boundary + sep), `${name}: ${specifier}`).toBe(true);
      } else if (test && specifier.startsWith(manifest.name + '/')) {
        // Package entry-point tests resolve the same self-reference as an external consumer.
        expect(Object.hasOwn(manifest.exports, '.' + specifier.slice(manifest.name.length)), `${name}: ${specifier}`).toBe(true);
      } else if (!(test && specifier.startsWith('node:'))) {
        const parts = specifier.split('/');
        const dependency = specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]!;
        expect((test ? testDependencies : dependencies).has(dependency), `${name}: undeclared dependency ${specifier}`).toBe(
          true
        );
      }
    }

    if (source.includes(abrEffects)) {
      checkColorImports(name, source, imports.filter(({ fileName }) => fileName === abrEffects).length);
    }
  }
});

it('keeps diagnostic dependencies outside the Paint kernel and runtime helpers', () => {
  const src = fileURLToPath(new URL('.', import.meta.url));
  const files = ts.sys.readDirectory(
    src,
    ['.ts', '.tsx', '.mts', '.cts'],
    ['runtime/assemble.ts', 'runtime/middleware/**', '**/*.test.*', '**/*.spec.*'],
    ['runtime/**/*', 'paintRuntime.ts']
  );
  for (const file of files) {
    const name = relative(src, file);
    const source = readFileSync(file, 'utf8');
    for (const { fileName: specifier } of ts.preProcessFile(source, true, true).importedFiles) {
      const target = relative(src, resolve(dirname(file), specifier)).split(sep).join('/').replace(/\.[cm]?[jt]sx?$/, '');
      const forbidden =
        target === 'paintDebugEnabled' ||
        target === 'intentLog' || target.startsWith('intentLog/') ||
        target.startsWith('runtime/middleware/') ||
        (target === 'runtime/assemble' && name !== 'paintRuntime.ts');
      expect(forbidden, `${name}: diagnostic dependency ${specifier}`).toBe(false);
    }

    const ast = ts.createSourceFile(name, source, ts.ScriptTarget.Latest);
    for (const statement of ast.statements) {
      const bindings = ts.isImportDeclaration(statement) ? statement.importClause?.namedBindings :
        ts.isExportDeclaration(statement) ? statement.exportClause : undefined;
      if (bindings && (ts.isNamedImports(bindings) || ts.isNamedExports(bindings))) {
        for (const binding of bindings.elements) {
          const symbol = (binding.propertyName ?? binding.name).text;
          expect(diagnosticSymbols.has(symbol), `${name}: diagnostic binding ${symbol}`).toBe(false);
        }
      }
    }
  }
});

it('limits runtime services to explicit capabilities, including local helper signatures', () => {
  const runtime = fileURLToPath(new URL('./runtime/', import.meta.url));
  const files = ts.sys.readDirectory(runtime, ['.ts'], undefined, ['**/*Service.ts', 'drawingState.ts']);
  expect(files.length).toBeGreaterThan(0);

  const violations: string[] = [];
  for (const path of files) {
    const file = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
    const names = new Set(['RuntimeState']);
    for (const statement of file.statements) {
      if (!ts.isImportDeclaration(statement)) {
        continue;
      }

      const bindings = statement.importClause?.namedBindings;
      if (bindings && ts.isNamedImports(bindings)) {
        for (const binding of bindings.elements) {
          if (binding.propertyName?.text === 'RuntimeState') {
            names.add(binding.name.text);
          }
        }
      }
    }

    function visit(node: ts.Node) {
      if (ts.isTypeReferenceNode(node) && names.has(ts.isIdentifier(node.typeName) ? node.typeName.text : node.typeName.right.text)) {
        const parent = node.parent;
        const member = ts.isIndexedAccessTypeNode(parent) && parent.objectType === node;
        const pick = ts.isTypeReferenceNode(parent) && parent.typeName.getText(file) === 'Pick' &&
          parent.typeArguments?.[0] === node && explicitKeys(parent.typeArguments[1]);
        if (!member && !pick) {
          const { line } = file.getLineAndCharacterOfPosition(node.getStart(file));
          violations.push(`${relative(runtime, path)}:${line + 1} use Pick<RuntimeState, ...> with explicit keys`);
        }
      }

      ts.forEachChild(node, visit);
    }
    visit(file);
  }
  expect(violations).toEqual([]);
});

function explicitKeys(node: ts.TypeNode | undefined): boolean {
  if (!node) {
    return false;
  }
  return ts.isUnionTypeNode(node) ? node.types.every(explicitKeys) :
    ts.isLiteralTypeNode(node) && ts.isStringLiteral(node.literal);
}

/** Require named imports of ABR effects so aliases cannot hide a moved color utility. */
function checkColorImports(name: string, source: string, importCount: number) {
  const file = ts.createSourceFile(name, source, ts.ScriptTarget.Latest);
  let checked = 0;
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) {
      continue;
    }
    const specifier = statement.moduleSpecifier;
    if (!specifier || !ts.isStringLiteral(specifier) || specifier.text !== abrEffects) {
      continue;
    }

    const bindings = ts.isImportDeclaration(statement) ? statement.importClause?.namedBindings : statement.exportClause;
    if (bindings && (ts.isNamedImports(bindings) || ts.isNamedExports(bindings))) {
      checked++;
      for (const binding of bindings.elements) {
        const symbol = (binding.propertyName ?? binding.name).text;
        expect(colorMixingSymbols.has(symbol), `${name}: import ${symbol} from paint-gpu/colorMixing`).toBe(false);
      }
    } else {
      throw new Error(`${name}: use named imports or exports for ${abrEffects}`);
    }
  }
  expect(checked, `${name}: use named imports or exports for ${abrEffects}`).toBe(importCount);
}

const abrGpuModules = new Set([
  '@app-game/abr-paint/gpu/commandBatch',
  '@app-game/abr-paint/gpu/commandSlots',
  '@app-game/abr-paint/gpu/layerComposite',
  '@app-game/abr-paint/gpu/paintRound'
]);
const abrEffects = '@app-game/abr-brush/effects';
const diagnosticSymbols = new Set([
  'paintDebugEnabled', 'intentCapture', 'intentReplay', 'createIntentCapture', 'replayPaintIntents',
  'IntentReplayHooks', 'createDiagnosticMiddleware', 'createCaptureMiddleware', 'createReplayMiddleware'
]);
const colorMixingSymbols = new Set([
  'ColorMixing', 'decodePremultiplied', 'encodePremultiplied', 'linearSourceOver',
  'lockAlpha', 'mixPremultiplied', 'sampleMixing'
]);
