// @description Keep deleted and edited messages visible in chat, and review them in a journal. Rusty port of Adv. Message Logger.
// @version 0.1.0
// @author dariussbezy
// @platform mobile
// @permissions gateway

// Messages Discord sent this session, to know what a deleted or edited one said.
const MAX_CACHED = 5000;
const MAX_JOURNAL = 500;
const RED = 0xfff23f42;
const MUTED = 0xff949ba4;

const cache = new Map();
const deleted = new Set();
const edits = new Map();
let journal = rusty.storage.get("journal") ?? [];
let me = null;

const settings = rusty.settings.define({
  logDeletes: { type: "switch", title: "Log deletions", default: true },
  logEdits: { type: "switch", title: "Log edits", default: true },
  skipBots: { type: "switch", title: "Skip bots", default: true },
  skipMine: { type: "switch", title: "Skip my messages", default: true },
  deletedMessages: {
    type: "button",
    title: "Deleted messages",
    onPress: () => showJournal("deleted"),
  },
  editedMessages: {
    type: "button",
    title: "Edited messages",
    onPress: () => showJournal("edited"),
  },
  clearJournal: {
    type: "button",
    title: "Clear journal",
    onPress: () => {
      journal = [];
      save();
      rusty.ui.toast("Journal cleared");
    },
  },
});

function save() {
  rusty.storage.set("journal", journal);
}

function remember(message) {
  if (!message?.id) return;
  cache.delete(message.id);
  cache.set(message.id, {
    content: message.content ?? "",
    author: message.author?.global_name ?? message.author?.username ?? "Unknown",
    authorId: message.author?.id ?? null,
    bot: Boolean(message.author?.bot),
    channelId: message.channel_id,
  });
  if (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value);
}

function skipped(info) {
  if (!info) return false;
  if (settings.skipBots && info.bot) return true;
  return Boolean(settings.skipMine && me && info.authorId === me);
}

function record(kind, id, info, before) {
  journal.unshift({
    kind,
    id,
    channelId: info?.channelId ?? null,
    author: info?.author ?? "Unknown",
    content: info?.content ?? "",
    before: before ?? null,
    at: Date.now(),
  });
  if (journal.length > MAX_JOURNAL) journal.length = MAX_JOURNAL;
  save();
}

function showJournal(kind) {
  const entries = journal.filter((entry) => entry.kind === kind);
  const text = entries.length
    ? entries
        .map((entry) => {
          const when = new Date(entry.at).toLocaleString();
          const body =
            kind === "edited"
              ? `${entry.before} -> ${entry.content}`
              : entry.content || "(no text)";
          return `${when}  ${entry.author}\n${body}`;
        })
        .join("\n\n")
    : "Nothing logged yet.";
  rusty.ui.showSheet({
    title: kind === "edited" ? "Edited messages" : "Deleted messages",
    text,
  });
}

const accessory = rusty.ui.addMessageAccessory({
  render(ctx) {
    if (ctx.currentUserId) me = ctx.currentUserId;
    if (deleted.has(ctx.messageId)) return { text: "Deleted", color: RED, tint: RED };
    const previous = edits.get(ctx.messageId);
    if (previous?.length) {
      return { text: `Edited from: ${previous[previous.length - 1]}`, color: MUTED };
    }
    return null;
  },
});

function redraw(id) {
  accessory.update?.(id);
}

const gateway = rusty.gateway;

rusty.on(gateway.ready, (ready) => {
  me = ready.user?.id ?? me;
});
rusty.on(gateway.messageCreate, remember);

rusty.hook(gateway.messageUpdate, {
  before(message) {
    const old = cache.get(message.id);
    if (
      settings.logEdits &&
      old &&
      typeof message.content === "string" &&
      message.content !== old.content &&
      !skipped(old)
    ) {
      record("edited", message.id, { ...old, content: message.content }, old.content);
      const history = edits.get(message.id) ?? [];
      history.push(old.content || "(no text)");
      edits.set(message.id, history);
      redraw(message.id);
    }
    remember(message);
  },
});

// Dropping the delete keeps the message on screen; the accessory marks it.
function onDelete(id) {
  const info = cache.get(id);
  if (!settings.logDeletes || skipped(info)) return false;
  deleted.add(id);
  record("deleted", id, info);
  redraw(id);
  return true;
}

rusty.hook(gateway.messageDelete, {
  before(payload) {
    return onDelete(payload.id) ? false : undefined;
  },
});

rusty.hook(gateway.messageDeleteBulk, {
  before(payload) {
    const kept = payload.ids.filter((id) => onDelete(id));
    if (!kept.length) return undefined;
    const rest = payload.ids.filter((id) => !kept.includes(id));
    if (!rest.length) return false;
    return { ...payload, ids: rest };
  },
});

rusty.onUnload(() => {
  accessory();
});
