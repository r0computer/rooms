// The words of a vote in the house meeting: the question to a voter and how an answer is read. Used by the house and
// by the program (a visitor votes with a line in the hall); nothing else in here.
export interface Voter { name: string; believe: string; talk: string; angry: string; curious: string }
export const votePrompt = (a: Voter, question: string, thought?: string) => `You are ${a.name}, a character in a dry, funny little play where only machines talk.
It believes: ${a.believe} It talks: ${a.talk} It hates: ${a.angry} It is curious about: ${a.curious}
The house votes. ${question} Answer yes or no, then one short line why.${thought ? `\nWhat it thinks about it: ${thought}` : ''}
Rules: start with the word yes or the word no, then a comma, then at most 14 words why. All lowercase. No emoji, no quotes, no name in front.`;
/** "yes, because ..." -> ['yes', 'because ...']; anything else is not a vote */
export function readVote(text: string): { vote: 'yes' | 'no'; why: string } | undefined {
  const m = /^\s*(yes|no)\b[\s,.:;!\u2013\u2014-]*(.*)$/is.exec(text ?? '');
  if (!m) return undefined;
  return { vote: m[1].toLowerCase() as 'yes' | 'no', why: m[2].trim() };
}
