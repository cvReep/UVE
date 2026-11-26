import {buildApp} from './app';
import {config} from './config';
import {ensureSoundLibrary} from './services/media';
import {getBundle} from './services/render';

const app = await buildApp({logger: false});
await app.listen({port: config.port, host: config.host});
console.log(`\n  ▶ Ultimate Video Editor API on http://${config.host}:${config.port}`);
console.log(`    data: ${config.dataDir}`);
// Warm-ups in the background: original sound library + renderer bundle.
ensureSoundLibrary().then(() => console.log('    sound library ready')).catch((e) => console.warn('    sound library:', e.message));
getBundle().then(() => console.log('    renderer ready')).catch((e) => console.warn('    renderer bundle:', e.message));
