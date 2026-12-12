#!/usr/bin/env node
/**
 * Print Paint's runtime definitions as JSON with `pnpm -s paint:introspect`.
 * Use `--out <file>` to write the JSON directly to a file.
 */
import { Console } from 'node:console';
import { realpathSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

/** Load the same TS and JSX modules as Paint, with no app config, dependency scan or listeners. */
export async function createIntrospectionServer() {
  const { createLogger, createRunnableDevEnvironment, createServer } = await import('vite');
  const { default: solid } = await import('vite-plugin-solid');
  return createServer({
    root: fileURLToPath(new URL('../', import.meta.url)),
    configFile: false,
    envFile: false,
    appType: 'custom',
    customLogger: createLogger('warn', { console: new Console(process.stderr) }),
    plugins: [solid({ ssr: true })],
    ssr: { noExternal: [/^@app-game\//] },
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, watch: null, ws: false, hmr: false },
    environments: {
      ssr: {
        dev: {
          createEnvironment: (name, config, context) => createRunnableDevEnvironment(name, config, {
            ...context,
            hot: false,
            runnerOptions: { hmr: false }
          })
        }
      }
    }
  });
}

/** Writes the requested metadata. The server factory can supply a custom module loader. */
export async function runPaintIntrospection(args, openServer = createIntrospectionServer) {
  const { values } = parseArgs({ args, options: {
    section: { type: 'string' },
    pretty: { type: 'boolean' },
    out: { type: 'string' },
    help: { type: 'boolean', short: 'h' }
  } });
  const sectionNames = Object.keys(sections);
  if (values.help) {
    process.stdout.write(`Usage: pnpm -s paint:introspect [--section <name>] [--pretty] [--out <file>]\n\n` +
      `Sections: ${sectionNames.join(', ')}. Defaults to all sections.\n` +
      `  --pretty       Indent the JSON.\n` +
      `  --out <file>   Write JSON to a file relative to the working directory.\n`);
    return;
  }

  if (values.section !== undefined && !Object.hasOwn(sections, values.section)) {
    throw new Error(`Expected --section ${sectionNames.join('|')}.`);
  }

  // Node's console methods and plugins that write directly both use this stream.
  const write = process.stdout.write;
  process.stdout.write = process.stderr.write.bind(process.stderr);
  let json;
  try {
    json = await serializeSections(values.section === undefined ? sectionNames : [values.section], values.pretty, openServer);
  } finally {
    process.stdout.write = write;
  }

  if (values.out !== undefined) {
    await writeFile(values.out, json);
  } else {
    write.call(process.stdout, json);
  }
}

async function serializeSections(names, pretty, openServer) {
  const server = await openServer();
  try {
    const descriptions = {};
    const runner = server.environments.ssr.runner;
    for (const name of names) {
      descriptions[name] = await sections[name](runner);
    }

    return `${JSON.stringify(descriptions, null, pretty ? 2 : undefined)}\n`;
  } finally {
    await server.close();
  }
}

const sections = {
  async properties(runner) {
    const { describePaintProperties } = await runner.import('/src/features/properties/index.ts');
    return describePaintProperties();
  },
  async operators(runner) {
    const { createPaintOperators, describeOperator } = await runner.import('/src/features/operators/index.ts');
    const { describeLegoOperators } = await runner.import('/src/variants/lego/legoOperators.ts');
    return [...createPaintOperators().map(describeOperator), ...describeLegoOperators()];
  },
  async features(runner) {
    const { describePaintFeatures } = await runner.import('/src/features/session/sessionFeatures.ts');
    return describePaintFeatures();
  },
  async renderGraph(runner) {
    const path = fileURLToPath(new URL('../../../packages/paint-core/src/gpu/frameComposerPasses.ts', import.meta.url));
    const { frameComposerPasses } = await runner.import(path);
    return frameComposerPasses;
  },
  async parts(runner) {
    const { partDefinitions, outsideParts, replacedKinds, partDefaultSpan } = await runner.import('/src/variants/lego/parts.tsx');
    const describe = (part) => describePart(part, partDefaultSpan(part.kind));
    return {
      base: partDefinitions.map(describe),
      outside: outsideParts.map(describe),
      aliases: replacedKinds
    };
  }
};

/**
 * Serialize presentation data without calling bindings, room predicates or default look selection. `property` is the
 * part's property path, a concrete address or a symbolic target such as `{ layer: 'active', field: 'opacity' }`.
 */
function describePart({ kind, family, group, label, icon, section, studioOnly, stretch, looks, owned, property, hasPopup }, defaultSpan) {
  return {
    kind, family, group, label, icon, section, defaultSpan, studioOnly, stretch, owned, property, hasPopup,
    ...(looks && {
      looks: {
        auto: 'dynamic',
        options: looks.looks.map(({ id, label, min, fits }) => ({ id, label, min, ...(fits && { fits: 'dynamic' }) }))
      }
    })
  };
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await runPaintIntrospection(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
