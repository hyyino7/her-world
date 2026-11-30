import {spawnSync} from 'node:child_process';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('../../',import.meta.url));
const binary = process.env.DSH_CHATBOT_ELECTRON_PATH ||
  join(process.env.DSH_HOME || join(homedir(),'.dsh'),'electron/Electron.app/Contents/MacOS/Electron');
const env = {...process.env};
delete env.ELECTRON_RUN_AS_NODE;
const result = spawnSync(binary,[join(root,'tests/room/room-stage0-window.cjs')],{
  cwd:root, env, stdio:'inherit', timeout:180000
});
if (result.error) throw result.error;
if (result.signal) console.error('Room Electron 退出信号',result.signal);
process.exitCode = result.status ?? 1;
