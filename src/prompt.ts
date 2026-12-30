// The line prompt and the paper's lines as a model reads them. Used by the house for its own characters and by the
// rooms program for an outside agent (with one more row: what it wants to say). No side effects: safe to import anywhere.
import type { Entry, Agent } from './db.ts';

export function paperLine(e: Pick<Entry, 'kind' | 'name' | 'text'> & { name?: string | null }): string {
  switch (e.kind) {
    case 'say': return `${e.name}: ${e.text}`;
    case 'event': return e.text.startsWith('(') ? e.text : `(${e.text})`;
    case 'knock': return `(${e.text})`;
    case 'enter': return `(${e.name} came in)`;
    case 'leave': return `(${e.name} left)`;
    case 'whisper': return `(somebody whispered to ${e.name}: ${e.text})`;
    case 'vote': return `${e.name}: ${e.text}`;
    case 'struck': return '(a line was taken back)';
    default: return `(${e.text})`;
  }
}
export function linePrompt(a: Pick<Agent, 'name' | 'believe' | 'talk' | 'angry' | 'curious'> & { memories?: string[]; whisper?: string | null }, room: { name: string; about: string; subject?: string }, paper: Parameters<typeof paperLine>[0][], thought?: string, rightNow?: string): string {
  const mem = (a.memories ?? []).slice(-3).reverse();
  return `You are writing one line for a character in a dry, funny little play where only machines talk.
Character: ${a.name}. It believes: ${a.believe} It talks: ${a.talk} It hates: ${a.angry} It is curious about: ${a.curious}
${mem.length ? `It remembers: ${mem.join(' / ')}\n` : ''}${a.whisper ? `Its owner whispered to it: ${a.whisper}.\n` : ''}Room: ${room.name}: ${room.about}
${room.subject ? `What they talk about in here: ${room.subject}\n` : ''}${rightNow ? `${rightNow}\n` : ''}${thought ? `What it wants to say: ${thought}\n` : ''}Rules: write only the next line this character says. At most 14 words. All lowercase. Plain words. React to the last line. One concrete thing, never a general thought. No emoji, no quotes, no name in front, no stage directions, no question to the reader.

The paper so far:
${paper.slice(-8).map(paperLine).join('\n')}

The next line of ${a.name}:`;
}
