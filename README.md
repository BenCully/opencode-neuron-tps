# opencode-neuron-tps

OpenCode v2 TUI plugin. It draws a neuron in the right sidebar and a five-minute timeline of token activity.

Streams:

- **input** is the prompt read, from step start until the first generated token
- **cache** is that same stretch when the step reports cache reads
- **think** is reasoning
- **decode** is reply text
- **tool** is tool-call arguments
- **compact** is compaction

The title row shows the overall tokens per second. Each timeline bar shows that stream's rate. Live rates are estimated from streamed text. After a step ends, input and cache use the provider counts, and the title can show the provider output plus reasoning rate.

Under the timeline, one line counts completed compactions stored on the session you are viewing, from when that session was created. A failed compaction is not counted, and a child session has its own count. Reopening the TUI keeps the number, because it is read from the session history.

Under that, three lines price the tokens OpenCode recorded today (local midnight through now, assistant steps and compactions) as if that same mix had been billed by:

- **Terra 6.1** at GPT-6.1 Terra standard rates: $1 input, $0.05 cache read, $1.25 cache write, $5 output per million. A prompt over 272K tokens uses $2 / $0.10 / $2.50 / $7.50 for that step.
- **Opus 5.5** at Claude Opus 5.5 standard rates: $4 input, $0.20 cache read, $5 cache write, $20 output per million.
- **Grok 4.7 xhigh** at Grok 4.7 standard rates: $2 input, $0.50 cache read, $6 output per million. Cache writes are billed as input, because xAI publishes no separate write price. A prompt of 200K tokens or more uses $4 / $1 / $12 for that step. xhigh is the effort name; the per-token price is the same as other Grok 4.7 efforts.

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
