import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const paintDir = resolve(scriptDir, '..');
const recordingsDir = join(paintDir, 'recordings');

const args = process.argv.slice(2);
const noScreen = args.includes('--no-screen');
const serialIdx = args.indexOf('--serial');
const explicitSerial = serialIdx !== -1 ? args[serialIdx + 1] : process.env.ANDROID_SERIAL;
const note = args
  .filter((a, i) => a !== '--no-screen' && (serialIdx === -1 || (i !== serialIdx && i !== serialIdx + 1)))
  .join(' ')
  .trim();

const adb = resolveAdb();
const serial = resolveSerial(adb, explicitSerial);
const adbPrefix = serial ? ['-s', serial] : [];
const callArgs = [...adbPrefix, 'shell', 'content', 'call', '--uri', 'content://dev.appgame.paint.flight/', '--method', 'dump'];
if (note) {
  callArgs.push('--arg', shellQuote(note));
}

const rawResult = execFileSync(adb, callArgs, { encoding: 'utf8' }).trim();
const id = parseBundleField(rawResult, 'id');
const jsStatus = parseBundleField(rawResult, 'jsStatus') ?? 'unknown';
if (!id) {
  throw new Error(`Flight dump failed or returned no id.\nRaw adb output:\n${rawResult}`);
}

const outDir = join(recordingsDir, id);
mkdirSync(outDir, { recursive: true });

const tarDump = spawnSync(
  adb,
  [...adbPrefix, 'exec-out', 'run-as', 'dev.appgame.paint', 'tar', '-C', `files/flight-dumps/${id}`, '-cf', '-', '.'],
  { maxBuffer: 64 * 1024 * 1024 }
);
if (tarDump.status !== 0) {
  throw new Error(`Failed to pull flight dump from device: ${tarDump.stderr?.toString('utf8') ?? ''}`);
}

const untar = spawnSync('tar', ['-xf', '-', '-C', outDir], { input: tarDump.stdout });
if (untar.status !== 0) {
  throw new Error(`Failed to extract flight dump: ${untar.stderr?.toString('utf8') ?? ''}`);
}

if (!noScreen) {
  const shot = spawnSync(adb, [...adbPrefix, 'exec-out', 'screencap', '-p'], { maxBuffer: 32 * 1024 * 1024 });
  if (shot.status === 0 && shot.stdout.length > 0) {
    writeFileSync(join(outDir, 'device-screen.png'), shot.stdout);
  }
}

printSummary(outDir, jsStatus);

function resolveAdb() {
  const candidate = join(homedir(), 'Library/Android/sdk/platform-tools/adb');
  return existsSync(candidate) ? candidate : 'adb';
}

function resolveSerial(adbPath, explicit) {
  if (explicit) {
    return explicit;
  }

  const output = execFileSync(adbPath, ['devices'], { encoding: 'utf8' });
  const online = output
    .split('\n')
    .slice(1)
    .map((line) => line.trim().split(/\s+/))
    .filter((parts) => parts.length >= 2 && parts[1] === 'device')
    .map((parts) => parts[0]);
  if (online.length <= 1) {
    return online[0];
  }

  const physical = online.filter((id) => !id.startsWith('emulator-'));
  if (physical.length === 1) {
    return physical[0];
  }

  throw new Error(`Multiple ADB devices attached (${online.join(', ')}). Pass --serial <id> or set ANDROID_SERIAL.`);
}

function shellQuote(value) {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function parseBundleField(output, key) {
  const match = new RegExp(`\\b${key}=([^,\\}\\]]+)`).exec(output);
  return match?.[1]?.trim();
}

function printSummary(dir, jsStatus) {
  const readJson = (name) => {
    const file = join(dir, name);
    return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : undefined;
  };
  const meta = readJson('meta.json');
  const nativeMotion = readJson('native-motion.json');
  const consoleLog = readJson('console.json');
  const flight = readJson('flight.json');
  const recording = readJson('recording.json');

  console.log(`Flight dump saved: ${dir}`);
  console.log(
    `  jsStatus=${jsStatus}  nativeSamples=${meta?.nativeSamples ?? 0}  jsEvents=${meta?.jsEvents ?? 0}  console=${meta?.consoleEntries ?? 0}`
  );
  if (existsSync(join(dir, 'device-screen.png'))) {
    console.log(`  screenshot: ${join(dir, 'device-screen.png')}`);
  }

  const brush = flight?.extra?.brush;
  if (brush) {
    const engineId = brush.engine?.id ?? 'round';
    const psSmooth = brush.engine?.settings?.values?.useSmoothing
      ? brush.engine?.settings?.values?.smoothing?.amount
      : 0;
    console.log(
      `  brush: preset=${flight.extra.preset ?? '?'} engine=${engineId} size=${brush.size} opacity=${brush.opacity} ` +
        `stroke=${brush.stroke?.mode}(stab=${brush.stroke?.stabilizer},catchUp=${brush.stroke?.catchUp}) psSmooth=${psSmooth ?? 0}`
    );
  }

  const nativeStats = lastPenStrokeStats(
    (nativeMotion?.samples ?? []).filter((s) => !s.generic && (s.tool === 'pen' || s.tool === 'eraser')),
    (s) => s.action === 'down',
    (s) => s.action === 'move',
    (s) => s.action === 'up' || s.action === 'cancel',
    (s) => s.t,
    (s) => s.hist
  );
  if (nativeStats) {
    console.log(
      `  last pen stroke (Android Native): samples=${nativeStats.count} (hist=${nativeStats.hist}) ` +
        `hz=${nativeStats.hz} avgDt=${nativeStats.avgDt}ms minDt=${nativeStats.minDt}ms maxDt=${nativeStats.maxDt}ms`
    );
  }

  const jsPenEvents = [];
  for (const e of recording?.events ?? []) {
    if (e.kind !== 'pointer' || e.pointerType !== 'pen' || e.type === 'pointermove') {
      continue;
    }

    if (e.type === 'pointerrawupdate' && e.coalesced?.length) {
      for (const c of e.coalesced) {
        jsPenEvents.push({ type: 'pointerrawupdate', time: c.time, coalesced: true });
      }
    } else {
      jsPenEvents.push({ type: e.type, time: e.time, coalesced: false });
    }
  }

  const jsStats = lastPenStrokeStats(
    jsPenEvents,
    (e) => e.type === 'pointerdown',
    (e) => e.type === 'pointerrawupdate',
    (e) => e.type === 'pointerup' || e.type === 'pointercancel',
    (e) => e.time,
    (e) => e.coalesced
  );
  if (jsStats) {
    console.log(
      `  last pen stroke (WebView JS raw): samples=${jsStats.count} (coalesced=${jsStats.hist}) ` +
        `hz=${jsStats.hz} avgDt=${jsStats.avgDt}ms minDt=${jsStats.minDt}ms maxDt=${jsStats.maxDt}ms ` +
        `deliveryLagAvg=${flight?.pointerSummary?.avgDeliveryLagMs ?? '?'}ms max=${flight?.pointerSummary?.maxDeliveryLagMs ?? '?'}ms`
    );
  }

  const frames = flight?.frames ?? [];
  if (frames.length) {
    const renders = frames.map((f) => f.renderMs).sort((a, b) => a - b);
    const avgRender = (renders.reduce((a, b) => a + b, 0) / renders.length).toFixed(2);
    const p95Render = renders[Math.floor(renders.length * 0.95)].toFixed(2);
    const maxRender = renders.at(-1).toFixed(2);
    const maxQueue = Math.max(...frames.map((f) => f.queueWaitMs)).toFixed(2);
    console.log(
      `  worker frames: count=${frames.length} renderMs(avg/p95/max)=${avgRender}/${p95Render}/${maxRender} maxQueueWait=${maxQueue}ms`
    );
  }

  const trace = flight?.extra?.trace;
  const errors = [...(trace?.errors ?? []), ...(trace?.gpuErrors ?? [])];
  const consoleErrors = (consoleLog?.entries ?? []).filter((e) => e.level === 'ERROR');
  if (errors.length || consoleErrors.length) {
    console.log(`  errors: trace=${errors.length} console=${consoleErrors.length}`);
    for (const err of errors.slice(-5)) {
      console.log(`    [trace/${err.source}] ${err.message}`);
    }
    for (const err of consoleErrors.slice(-5)) {
      console.log(`    [console] ${err.message}`);
    }
  } else {
    console.log('  errors: 0');
  }

  if (recording && existsSync(join(scriptDir, 'recording-timeline.mjs'))) {
    const timeline = spawnSync('node', [join(scriptDir, 'recording-timeline.mjs'), join(dir, 'recording.json')], {
      encoding: 'utf8'
    });
    if (timeline.status === 0 && timeline.stdout) {
      const lines = timeline.stdout.trimEnd().split('\n');
      console.log('\n--- timeline (tail) ---');
      console.log(lines.slice(-30).join('\n'));
    }
  }
}

function lastPenStrokeStats(items, isDown, isMove, isUp, getTime, isHist) {
  const strokes = [];
  let current = null;
  for (const item of items) {
    if (isDown(item)) {
      current = [item];
    } else if (current && isMove(item)) {
      current.push(item);
    } else if (current && isUp(item)) {
      if (current.length > 2) {
        strokes.push(current);
      }
      current = null;
    }
  }

  const last = strokes.at(-1) ?? (current && current.length > 2 ? current : undefined);
  if (!last) {
    return undefined;
  }

  const dts = [];
  let hist = 0;
  for (let i = 1; i < last.length; i++) {
    if (isHist(last[i])) {
      hist++;
    }
    const dt = getTime(last[i]) - getTime(last[i - 1]);
    if (dt >= 0) {
      dts.push(dt);
    }
  }

  if (!dts.length) {
    return undefined;
  }

  const avg = dts.reduce((a, b) => a + b, 0) / dts.length;
  return {
    count: last.length - 1,
    hist,
    hz: avg > 0 ? +(1000 / avg).toFixed(1) : 0,
    avgDt: +avg.toFixed(2),
    minDt: +Math.min(...dts).toFixed(2),
    maxDt: +Math.max(...dts).toFixed(2)
  };
}
