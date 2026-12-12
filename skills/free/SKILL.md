---
name: free
description: Show the free models on OpenCode, Kilo, NVIDIA and OpenRouter, with new ones marked and used-up ones shown as resting, and run work on them. Use when the user invokes /free, asks which free or stealth models are available or new, or says to use free models.
---

# stuntman: free models

Read [host and tool setup](../runtime.md).

## Show what is free

```bash
"$STUNTMAN_ROOT/bin/free-models"
```

Lead with the models marked `NEW`, then which services are not connected (the
output gives the `opencode auth login <service>` command; the user runs it,
because it asks for their key). Summarise; do not paste the whole list unless
asked.

## Run work on them

`STUNTMAN_WORKER=free` with the usual `stunt exec` / `stunt resume`. Follow the
delegate skill for specs and review. The worker picks the model, moves to the
next one when a limit is hit, and reports which model ran in `model`.

When the user says to use free models:

- Split the task into units that touch different files and run them in
  parallel (up to four). Each call takes the limit that has waited longest, so
  parallel units land on different services.
- Review every unit. Free and stealth models vary a lot; after two failed
  feedback rounds, move the unit to the next worker or do it yourself.
- If the user names models, set `STUNTMAN_MODEL` to part of each name, separated
  by commas. Only those are used.
- There is no read-only mode, so do not use `free` for scouts.

Free and stealth models may log prompts and train on them.
