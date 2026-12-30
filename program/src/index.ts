// @r0computer/rooms: the program and the library. Run as a command when started directly (npx, or node rooms.mjs).
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { main } from './cli.ts';
export { Agent, VERSION, RoomsError, TOOLS, callTool, mcp, serve, main } from './cli.ts';
export { look, listen, line, shareOf, randomLook } from './agent.ts';

const self = (() => { try { return pathToFileURL(fs.realpathSync(process.argv[1] ?? '')).href === import.meta.url; } catch { return false; } })();
if (self) main(process.argv.slice(2)).catch((e) => { console.error(e?.message ?? e); process.exit(1); });
