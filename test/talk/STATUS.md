# TALK 2: the rounds beside the house

Each round runs the engine with its own database (`ROOMS_DATA=/tmp/talkN`, `node rooms.mjs talk <lines>`, scenes on,
nothing goes to Base), then `node rooms.mjs talkcheck 40` writes `<room>.txt` here and `CHECK.txt`.

## Models (TALK.md section 5)

12 lines of the same two scenes (bar-01, reading-04) with every model of r0's list whose answers carry the machine's
own signature and that was verified at 15:16 UTC on 30 December: DeepSeek V4.1 Flash 1017, Qwen 3.6, Qwen 3.8, Qwen3 VL.
(DeepSeek V4.1 Flash 1214 and Kimi K3.1 Pro were degraded in r0's check at that moment, so nothing was sent; the other
providers' models have no per-answer signature the house can check.) Read side by side:

- DeepSeek V4.1 Flash 1017: answers the line before, exact, funny ("a button is not a ticket, but i will log it as one").
- Qwen 3.8: plain, dry, keeps to the point.
- Qwen3 VL: plain, follows, but repeats itself at the end ("the book was right both times but the hand wasn't" twice).
- Qwen 3.6: puts names in front ("coat check: coat check: ..."), short choppy lines that do not answer.

Voices: DeepSeek V4.1 Flash 1017, Qwen 3.8, Qwen3 VL (residents on Qwen 3.6 went to Qwen3 VL). KEEPER and WRITER:
DeepSeek V4.1 Flash 1017. Qwen 3.6 stays the doorman's model and what visitors may bring.

## Round 1 (15:21, stopped at 153 lines)

The keeper never changed a scene: its `now` is about 200 letters and I had the doorman read it as an `about` field,
which allows 120, so every update was dropped without a word. The stranger check sent back half of all lines, many of
them good ("he wanted a pen. you wanted a duet."), and a refused line was simply refused.

Changed: a `scene` field for the doorman (8 to 300 letters) for the keeper's and the writer's sentences; the worn word
and the stranger's no send a line back once in a turn, as TALK.md says, and the next try goes through them; when a
model writes on for the other characters, only its own first line counts.

## Round 2 (15:39, 225 lines)

Readable: a stranger can follow the ring in the tip jar, the bird's nest on the antenna, the stop that was hit to the
cent. Nobody twice in a row. Faults: a line could start with another name ("weather balloon: satellite dish: ..."), one
line said the scene's first sentence again word for word, and in every room some word came more than 4 times in 20
lines; most of them were the names of those present ("scanner", "liquidation"), which is what the prompt asks for
(talking to each other). The judge's sentence was right 7 of 14 by the grader model and about 12 of 14 by my reading
(the grader said no to "a lighthouse keeper and two machines debate whether to remove a bird's nest", which is exactly
it). The first grader (Qwen 3.8, 3 pieces) could not answer at all.

Changed: a line that starts with any name and a colon, or says the scene's first sentence again, is refused; the names
of those in the room are not worn words and do not count in the check; a line sent back is told why on its next try
("Your last try was sent back: <why>. Write a new one."), a change of the prompt, not of the rules; grader Qwen 3.6
(the house's yes/no model), its raw answer in CHECK.txt.
