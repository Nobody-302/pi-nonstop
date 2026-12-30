# pi-nonstop

> **Early version.** It works in my tests, but so far only on Windows and with Pi 1.12. If something breaks or is confusing, please [report it](https://github.com/Nobody-302/pi-nonstop/issues/new/choose). Ideas are welcome too.

Works on a project while you are away, and stops when the work is done instead of inventing more.

You agree on goals first. Each goal has a command that proves it. After `/nonstop go` Pi works through them on its own git branch, one commit per step, and writes a report you can read when you are back.

## Install

```bash
pi install npm:@tintinweb/pi-subagents
pi install git:github.com/Nobody-302/pi-nonstop
```

[pi-subagents](https://github.com/tintinweb/pi-subagents) is required: it provides the helpers that do the work. You also need git. Tested with Pi 1.12 on Windows.

## Use

| Command | What it does |
|---|---|
| `/nonstop <what to build>` | Talk it through. Pi writes down goals, each with a check |
| `/nonstop go` | Approve the goals and start. From here you can leave |
| `/nonstop` | Show the board |
| `/nonstop pause`, `/nonstop resume` | Escape pauses too |
| `/nonstop web on`, `/nonstop web off` | Allow web tools during the run (off by default) |
| `/nonstop cancel` | Forget goals you have not approved |
| `/wrapup` | Finish the current card, check everything, write the report |
| `/wrapup now` | Stop right away and write the report |

The report is always up to date in `.nonstop/REPORT.md`.

## How it stays on track

- Only goals you approved exist, and no tool can change them afterwards.
- Work is split into cards. A card needs a command that **fails now**, so "tidy up the code" cannot become a card.
- "Done" means the board ran that command and it passed. The model's word does not count.
- A separate model call that sees only the goals and the card decides whether the card belongs.
- When the goals are met there are bug hunts. They end after two that find nothing.
- Everything else is written down as an idea, for you to decide.
- When a session gets long, a fresh one takes over from the board.

## What it will not do

During a run it blocks pushing, publishing, `gh` writes, and changes to Pi's own files. Work goes to a `nonstop/<date>` branch and yours stays as it is. This stops a model that gets curious. **It is not a sandbox**: helpers run shell commands with your permissions, so use a container if the project or the model is not trusted.

The web is off during a run unless you allow it. If you do, nothing checks web pages for text that tries to give the AI orders, and nobody is there to notice.

## Settings

`PI_NONSTOP_CONTEXT`: after how many tokens a session hands over. Default: half the model's context window, at most 80000.

## Development

`npm install`, then `npm test` and `npm run typecheck`.

## License

MIT
