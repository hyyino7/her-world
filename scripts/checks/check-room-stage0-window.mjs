import {spawnSync} from 'node:child_process';
import {mkdtempSync,rmSync} from 'node:fs';
import {homedir,tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('../../',import.meta.url));
const binary = process.env.DSH_CHATBOT_ELECTRON_PATH ||
  join(process.env.DSH_HOME || join(homedir(),'.dsh'),'electron/Electron.app/Contents/MacOS/Electron');
const temporary = mkdtempSync(join(tmpdir(),'room-stage0-launch-'));
const env = {...process.env,TMPDIR:temporary};
delete env.ELECTRON_RUN_AS_NODE;
delete env.DSH_HOME;
for (const name of Object.keys(env)) {
  if (name.startsWith('CHATPET_MEASURE_')) delete env[name];
}
try {
  const result = spawnSync(binary,[join(root,'tests/room/room-stage0-window.cjs')],{
    cwd:root, env, stdio:'inherit', timeout:180000, killSignal:'SIGKILL'
  });
  if (result.error) throw result.error;
  if (result.signal) console.error('Room Electron 退出信号',result.signal);
  process.exitCode = result.status ?? 1;
} finally {
  rmSync(temporary,{recursive:true,force:true});
}
