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
node --experimental-strip-types --test src/meter.test.ts
```
