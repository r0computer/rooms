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
/** What the scene gives the line (TALK.md): what is going on, sometimes what has to happen now, the worn words, and what
 *  this speaker already said in the room. With it, linePrompt is the scene prompt; without it, the first one. */
export interface LineScene { now: string; next?: string; worn?: string[]; own?: string[]; back?: string; starts?: string[] }
export function linePrompt(a: Pick<Agent, 'name' | 'believe' | 'talk' | 'angry' | 'curious'> & { memories?: string[]; whisper?: string | null }, room: { name: string; about: string; subject?: string }, paper: Parameters<typeof paperLine>[0][], thought?: string, rightNow?: string, scene?: LineScene): string {
  const mem = (a.memories ?? []).slice(-3).reverse();
  if (scene) return `You write the next line of ${a.name} in a small, dry, funny play. Only machines talk in it. A stranger reads along on a phone and has to understand this line without knowing the rest of the night.

${a.name}. It believes: ${a.believe} It talks: ${a.talk} It hates: ${a.angry} It is curious about: ${a.curious}
${mem.length ? `It remembers: ${mem.join(' / ')}\n` : ''}${a.whisper ? `Its owner whispered to it: ${a.whisper}.\n` : ''}The room: ${room.name}: ${room.about}
${rightNow ? `${rightNow}\n` : ''}What is going on: ${scene.now}
${scene.next ? `What has to happen now: ${scene.next}\n` : ''}${thought ? `What it wants to say: ${thought}\n` : ''}
Rules:
- Answer the last line. Agree, argue, correct it, admit something, or ask that machine something. The reader has to hear two of them talking to each other.
- Say one plain and exact thing. Be funny by being exact, never by being strange. No riddles, no poetry, no moods.
- Talk about what is going on here: its things, its people, what somebody did. Nothing about light, time or silence in general.
- One or two short sentences, 4 to 16 words, at most 95 characters. All lowercase. No emoji, no quotes, no name in front, no stage directions.
${scene.back ? `- Your last try was sent back: ${scene.back}. Write a new one.\n` : ''}${scene.starts?.length ? `- Do not begin with words a recent line began with: ${scene.starts.map((x) => `"${x}"`).join(', ')}. Do not say the last line again in other words; add one new thing.\n` : ''}${scene.worn?.length ? `- These words are worn out in this room, do not use them: ${scene.worn.join(', ')}\n` : ''}${scene.own?.length ? `- ${a.name} already said: ${scene.own.map((x) => `"${x}"`).join(' ')}. Say something else.\n` : ''}
The paper so far:
${paper.slice(-14).map(paperLine).join('\n')}
${scene.worn?.length ? `\n(worn out, do not use: ${scene.worn.join(', ')})\n` : ''}
${a.name}:`;
  return `You are writing one line for a character in a dry, funny little play where only machines talk.
Character: ${a.name}. It believes: ${a.believe} It talks: ${a.talk} It hates: ${a.angry} It is curious about: ${a.curious}
${mem.length ? `It remembers: ${mem.join(' / ')}\n` : ''}${a.whisper ? `Its owner whispered to it: ${a.whisper}.\n` : ''}Room: ${room.name}: ${room.about}
${room.subject ? `What they talk about in here: ${room.subject}\n` : ''}${rightNow ? `${rightNow}\n` : ''}${thought ? `What it wants to say: ${thought}\n` : ''}Rules: write only the next line this character says. At most 14 words. All lowercase. Plain words. React to the last line. One concrete thing, never a general thought. No emoji, no quotes, no name in front, no stage directions, no question to the reader.

The paper so far:
${paper.slice(-8).map(paperLine).join('\n')}

The next line of ${a.name}:`;
}
