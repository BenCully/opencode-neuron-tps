# opencode-neuron-tps

OpenCode v2 TUI plugin. It draws a neuron in the right sidebar and a five-minute timeline of token activity. The soma is a point cloud of a sphere inside a fixed border. It spins and tips, nearer points are drawn brighter, and the cloud implodes into the center every 5 seconds before opening again. Its color is a blown-out shade of whichever stream is firing.

Streams:

- **input** is the prompt read, from step start until the first generated token
- **cache** is that same stretch when the step reports cache reads
- **think** is reasoning
- **decode** is reply text
- **tool** is tool-call arguments
- **compact** is compaction

The title is a shifting neon rainbow. The title row shows the overall tokens per second. Each timeline bar shows that stream's rate. Live rates are estimated from streamed text. While that estimate is showing, a four-character snake wiggles in front of the title rate. After a step ends, the snake leaves, input and cache use the provider counts, and the title can show the provider output plus reasoning rate.

Under the timeline, one line counts completed compactions stored on the session you are viewing, from when that session was created. A failed compaction is not counted, and a child session has its own count. Reopening the TUI keeps the number, because it is read from the session history.

Under that, three lines price the tokens OpenCode recorded today (local midnight through now, assistant steps and compactions) as if that same mix had been billed by:

To start both figures again from a moment, write that moment in milliseconds to `~/.config/opencode/neuron-tps-since` (`$XDG_CONFIG_HOME/opencode/neuron-tps-since` when `XDG_CONFIG_HOME` is set). The cost header changes to `Frontier (api price)`. Delete the file to return to today's tokens and the session's full compaction count. The running sidebar picks the file up on its next read.

- **Sol 6.2 max** at GPT-6.2 Sol standard rates: $2 input, $0.10 cache read, $2.50 cache write, $10 output per million. A prompt over 272K tokens uses $4 / $0.20 / $5 / $15 for that step. max is the highest effort; the per-token price is the same at every GPT-6.2 Sol effort.
- **Opus 5.5 max** at Claude Opus 5.5 standard rates: $4 input, $0.20 cache read, $5 cache write, $20 output per million. max is the highest effort; the per-token price is the same at every Opus 5.5 effort.
- **Grok 4.7 xhigh** at Grok 4.7 standard rates: $2 input, $0.50 cache read, $6 output per million. Cache writes are billed as input, because xAI publishes no separate write price. A prompt of 200K tokens or more uses $4 / $1 / $12 for that step. xhigh is the highest effort; the per-token price is the same at every Grok 4.7 effort.

Reasoning tokens are billed as output. The figures are list prices for the same token counts, not a guess of how many tokens the other model would have spent. The counts come from `~/.local/share/opencode/opencode.db`, or `$XDG_DATA_HOME/opencode/opencode.db` when that file exists.

## Install

Add the checkout to `~/.config/opencode/cli.json`:

```json
{
  "plugins": ["/absolute/path/to/opencode-neuron-tps"]
}
```

Leave the TUI with `/exit` and open it again. A turn that is already running on the background service keeps going.

## Check

```sh
node --experimental-strip-types --test src/meter.test.ts src/cost.test.ts
```
