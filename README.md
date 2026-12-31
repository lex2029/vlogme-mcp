# VlogMe MCP server and API

Make a photo talk, sing, dance or move from your AI assistant or your own code. Join the clips into a vlog episode and bring the same host back in the next one.

- **MCP server (remote, Streamable HTTP):** `https://vlogme.ai/mcp`
- **REST API:** [guide](https://vlogme.ai/docs/api?utm_source=github&utm_medium=agent_directory&utm_campaign=vlogme_mcp), [OpenAPI 3.1](https://vlogme.ai/api/openapi.json), [job catalogue](https://vlogme.ai/api/catalog)
- **MCP setup guide:** [vlogme.ai/docs/mcp](https://vlogme.ai/docs/mcp?utm_source=github&utm_medium=agent_directory&utm_campaign=vlogme_mcp)
- **MCP Registry name:** `ai.vlogme/vlogme`

The server is hosted by VlogMe. There is nothing to install or run. This repository holds the registry entry, an agent skill and small examples.

## What it can do

| You have | You get |
|---|---|
| A portrait and a typed line | The photo says it, in a voice you choose |
| A portrait and your recording | The photo speaks with your voice |
| A portrait and a song you may use | The photo sings |
| A photo and a reference video | The person in the photo follows the dance |
| A photo and a description | The still moves |
| Several clips | One vlog episode, with cutaways over the speech |
| An image you already have | Image Editor actions, including editing by description |
| A video you already have | Video Editor actions, including trimming and enlarging |

Every clip starts from a photo. Use a portrait for speech and songs, a full-body photo for a dance, and any still for a moving shot.

## Connect

You need a VlogMe account. Most clients open the sign-in page by themselves, so there is no key to copy. You choose what the assistant may do, and you can disconnect it in [Account → API & MCP](https://vlogme.ai/account?utm_source=github&utm_medium=agent_directory&utm_campaign=vlogme_mcp#developer).

**Claude Code**

```sh
claude mcp add --transport http --scope user vlogme https://vlogme.ai/mcp
claude mcp login vlogme
```

**Codex CLI**

```sh
codex mcp add vlogme --url https://vlogme.ai/mcp
codex mcp login vlogme --scopes read,write
```

**Cursor**: add to `~/.cursor/mcp.json`, then sign in under Customize.

```json
{
  "mcpServers": {
    "vlogme": { "url": "https://vlogme.ai/mcp" }
  }
}
```

**Claude, VS Code, Gemini CLI and API keys:** see the [setup guide](https://vlogme.ai/docs/mcp?utm_source=github&utm_medium=agent_directory&utm_campaign=vlogme_mcp).

## Try it

> Use VlogMe to make portrait.jpg say: "The bakery opens at seven tomorrow. First coffee is on me." Suggest three voices. Show me the price of the speech and of the video before you start each one. It is a photo of me.

## How paid jobs work

1. The assistant asks for a quote. A quote charges nothing.
2. It shows you the credits and waits.
3. The job can start only at the quoted price. Repeating the same request does not charge twice.
4. A failed job ends without a result; read `error_message`.

Credits and plans are on the [pricing page](https://vlogme.ai/pricing?utm_source=github&utm_medium=agent_directory&utm_campaign=vlogme_mcp). A key or an assistant cannot buy them.

## Tools

| Task | Tools |
|---|---|
| See what is possible | `vlogme_get_catalog`, `vlogme_account`, `vlogme_list_voices` |
| Bring files in | `vlogme_create_upload`, `vlogme_complete_upload`, `vlogme_import_asset` |
| Make clips, speech and episodes | `vlogme_quote_job`, `vlogme_create_job`, `vlogme_wait_job`, `vlogme_get_job`, `vlogme_list_jobs` |
| Files | `vlogme_list_assets`, `vlogme_get_asset`, `vlogme_update_asset`, `vlogme_delete_asset` |
| Episode drafts | `vlogme_list_projects`, `vlogme_get_project`, `vlogme_save_project`, `vlogme_delete_project` |

Only `vlogme_create_job` spends credits. Keep it on "ask" in your client.

## In this repository

| Path | What it is |
|---|---|
| `server.json` | The MCP Registry entry |
| `skills/vlogme-talking-photos/SKILL.md` | A skill that teaches an agent the quote-first steps |
| `quickstarts/python`, `quickstarts/node` | A talking photo through the REST API, plus webhook verification |
| `LICENSE` | MIT license for this developer kit |

## Rules

Use only photos, voices, songs and videos you have permission to use. Do not use the face or voice of anyone under 18, and do not impersonate anyone. See the [Terms](https://vlogme.ai/terms?utm_source=github&utm_medium=agent_directory&utm_campaign=vlogme_mcp). Report misuse to abuse@vlogme.ai.

## Help

Questions: support@vlogme.ai. Problems with the examples: open an issue. Never paste your key into an issue.
