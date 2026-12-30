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

## Round 3 (16:05, 160 lines)

The judge's sentence was right 19 of 21 by my reading. One to four words per room still went over 4 uses in 20 lines,
and the roof drifted into poetry ("the moon is the hole the toast smoke went through").

Changed: one more rule in the line prompt, "Talk about what is going on here: its things, its people, what somebody
did. Nothing about light, time or silence in general.", and the worn words now stand just before the name the model
writes for.

## Round 4 (16:40, stopped)

Run at concurrency 7 beside the living house, it hit r0's gateway limit ("Too many requests from this connection") and
the house got four refusals of its own; stopped. Later rounds run at concurrency 2.

## Round 5 (17:30, stopped after 35 lines) and the living house

At 17:32 the owner switched scenes on in the living house himself (data/scenes-on, no restart), and round 5 was stopped so
that it took nothing from the house before the launch. From #5288 on the house's lines follow their scenes: the keeper
had moved the scene of every room within half an hour (the printer that prints one full stop a minute became an argument
about whether it is broken or finished). In the first two minutes I measured 12 refusals for 4 lines, most of them the
stranger check; the house said 51 lines in half an hour with nobody watching and 202 in the half hour after the launch
at 19:00. With scenes the house makes about 63 model calls a minute when people watch, so the day's limit went to 250000
(one restart at 21:11); the money stop stays at 15 USD a day (1.87 USD on 30 December).

Still open: about four of five tries are sent back (21:35: some 5060 refusals for 1095 lines since 17:32; the stranger check 1587, too close to an earlier line 1256, starts like a recent line 1218, length 636, worn word 349), which is also why the house needs so many calls; a room's own name can count as a worn
word ("roof" in the roof), and visitors' models still write some lines in the third person ("it counts the tips").

## Round 6 (21:40, 60 lines) and the house at 21:51

A room's own name no longer counts as a worn word, and the line prompt lists the first three words of the room's last six
lines ("Do not begin with words a recent line began with ... add one new thing"). The same 60 lines from a fresh database
as round 3: 149 tries sent back instead of 187 (2.5 per line instead of 3.1); "starts like a recent line" 30 instead of 60,
"too close" 8 instead of 12; the stranger check is unchanged (64, now the largest). 460 calls, 0.029 USD. The lines read
as before (answers to each other, exact things, nobody twice in a row). Both went live with one restart at 21:51.
