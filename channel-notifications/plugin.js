export const inject = ["react", "relay", "notifications", "settingsCards"];

function settingsKey({ viewer, origin }) {
  return `seiler.channel-notifications.v1:${JSON.stringify([viewer, origin])}`;
}

function selectedChannels(settings) {
  try {
    const saved = JSON.parse(settings);
    return new Set(Array.isArray(saved) ? saved : []);
  } catch {
    return new Set();
  }
}

function readSettings(key) {
  try {
    return localStorage.getItem(key) ?? "[]";
  } catch {
    return "[]";
  }
}

function joinedChannel(channel, viewer) {
  if (channel.archived || channel.huddle || channel.cached ||
    channel.metadataPending || channel.pending ||
    ["dm", "solo", "system"].includes(channel.channelType)) return false;

  const membership = channel.viewerMembership;
  return membership
    ? membership.pubkey === viewer && membership.joined
    : channel.members?.includes(viewer) === true;
}

function liveSession({ status, session, viewer, origin }) {
  return status === "ready" && viewer && origin &&
    typeof session.subscribeLive === "function" &&
    typeof session.subscribeIncoming === "function" &&
    typeof session.unread?.attention === "function";
}

function isFresh(message) {
  const age = Date.now() - message.createdAt * 1000;
  return age >= -30_000 && age <= 120_000;
}

export function apply(ctx) {
  const { relay, react, notifications } = ctx;
  const alerts = notifications.register({
    id: "all-messages",
    label: "Channel notifications",
  });
  const ui = ctx.reflect.get("ui");

  ctx.effect(() => {
    let connection;
    let stopLive;
    let stopIncoming;

    function clearSession() {
      stopLive?.();
      stopIncoming?.();
      stopLive = undefined;
      stopIncoming = undefined;
    }

    function bind() {
      const next = relay.snapshot();
      if (connection === next) return;
      const previous = connection;
      connection = next;
      if (previous?.session === next.session && previous.status === next.status &&
        previous.viewer === next.viewer && previous.origin === next.origin) return;
      clearSession();
      if (!liveSession(next)) return;

      const { session, origin, viewer } = next;
      const key = settingsKey(next);
      const nativeMode = (channelId) =>
        notifications.channelModes?.get(next.scope ?? `${origin}:${viewer}`, channelId);
      const current = () => connection?.session === session &&
        connection.status === "ready" && connection.viewer === viewer &&
        connection.origin === origin;
      const attentionFor = (message) =>
        session.unread.attention(message.channelId, message.messageId);
      const channelFor = (message) => session.channels.list().channels.find(
        (channel) => channel.id === message.channelId && joinedChannel(channel, viewer),
      );

      function notify(message, selected) {
        if (!current() || !isFresh(message) || !selected.has(message.channelId) ||
          nativeMode(message.channelId)) return;
        const channel = channelFor(message);
        if (!channel || attentionFor(message).mentioned) return;

        const authorId = message.workflowOwnerId ?? message.authorId;
        const authorName = session.names?.resolve(authorId, undefined, channel.members ?? [])
          ?? session.profiles?.snapshot().get(authorId)?.name;
        void alerts.submit({
          sourceKey: message.messageId,
          target: {
            version: 1,
            kind: "conversation",
            scope: { viewer, communityOrigin: origin },
            channelId: channel.id,
            messageId: message.messageId,
          },
          title: authorName ? `${authorName} in ${channel.name}` : channel.name,
          body: message.previewContent?.trim() || "New message",
          eligible: () => {
            if (!current() || !isFresh(message) || nativeMode(channel.id) ||
              !selectedChannels(readSettings(key)).has(channel.id) || !channelFor(message)) return false;
            const latest = attentionFor(message);
            return !latest.mentioned &&
              (!latest.viewing || notifications.notifyWhileViewing?.() === true);
          },
        }).catch((error) => console.error("Channel notification failed", error));
      }

      // Buzz emits the verified event batch before its sanitized incoming previews.
      // Match its thread parser: a valid marked reply tag makes the message a reply.
      let topLevelIds = new Set();
      stopLive = session.subscribeLive(({ events, channelId }) => {
        topLevelIds = new Set();
        if (!channelId) return;
        for (const event of events) {
          const isReply = event.tags.some(([name, id, , marker]) =>
            name === "e" && marker === "reply" && /^[0-9a-f]{64}$/i.test(id),
          );
          if (!isReply) topLevelIds.add(event.id);
        }
      });
      stopIncoming = session.subscribeIncoming((messages) => {
        const selected = selectedChannels(readSettings(key));
        for (const message of messages) {
          if (topLevelIds.delete(message.messageId) && !message.audience &&
            message.authorId !== viewer) notify(message, selected);
        }
      });
    }

    const stopRelay = relay.subscribe(bind);
    bind();
    return () => {
      stopRelay();
      connection = undefined;
      clearSession();
    };
  });

  const h = react.createElement;
  const Input = ui?.Input;
  const Switch = ui?.Switch;
  const emptyChannels = { status: "idle", channels: [] };
  const emptyList = () => emptyChannels;
  const unsubscribe = () => {};
  const noSubscription = () => unsubscribe;

  function Settings() {
    const connection = react.useSyncExternalStore(relay.subscribe, relay.snapshot);
    const key = settingsKey(connection);
    return h(ChannelSettings, { key, connection, settings: key });
  }

  function ChannelSettings({ connection, settings }) {
    const { session, viewer } = connection;
    const channels = react.useSyncExternalStore(
      session.channels?.subscribeList ?? noSubscription,
      session.channels?.list ?? emptyList,
    );
    const [saved, setSaved] = react.useState(() => readSettings(settings));
    const [query, setQuery] = react.useState("");
    const [error, setError] = react.useState("");
    const selected = selectedChannels(saved);

    function update(channelId, enabled) {
      const current = relay.snapshot();
      if (!liveSession(current) || settingsKey(current) !== settings ||
        !current.session.channels.list().channels.some(
          (channel) => channel.id === channelId && joinedChannel(channel, viewer),
        )) return;
      const next = selectedChannels(readSettings(settings));
      if (enabled) next.add(channelId);
      else next.delete(channelId);
      try {
        const value = JSON.stringify([...next]);
        localStorage.setItem(settings, value);
        setSaved(value);
        setError("");
      } catch {
        setError("Couldn’t save channel notifications on this device.");
      }
    }

    if (connection.status !== "ready") return h("p", null, "Connect to a community to choose channels.");
    if (!liveSession(connection)) return h("p", null, "This version of Buzz doesn’t expose live messages to plugins.");
    const joined = channels.channels.filter((channel) => joinedChannel(channel, viewer));
    if (!joined.length) {
      const text = channels.status === "ready"
        ? "Join a channel to turn on notifications."
        : "Waiting for Buzz to load your channels.";
      return h("p", null, text);
    }

    const filter = query.trim().toLocaleLowerCase();
    const matching = joined.filter((channel) => channel.name.toLocaleLowerCase().includes(filter))
      .sort((first, second) => first.name.localeCompare(second.name) || first.id.localeCompare(second.id));
    return h("div", { style: { display: "grid", gap: "var(--space-2)" } },
      h("p", null, "Get desktop alerts for new top-level messages while Buzz is running."),
      Input
        ? h(Input, { "aria-label": "Filter channels", placeholder: "Filter channels", value: query, onValueChange: setQuery })
        : h("input", { "aria-label": "Filter channels", placeholder: "Filter channels", value: query, onChange: (event) => setQuery(event.target.value) }),
      error && h("p", { role: "alert" }, error),
      matching.length === 0 && h("p", null, "No channels match."),
      ...matching.map(({ id, name }) => {
        const checked = selected.has(id);
        return h("div", {
          key: id,
          style: { display: "flex", justifyContent: "space-between", alignItems: "center", gap: "var(--space-2)" },
        },
        h("span", null, name),
        Switch
          ? h(Switch, { "aria-label": `Notify for ${name}`, checked, onCheckedChange: (enabled) => update(id, enabled) })
          : h("input", { type: "checkbox", "aria-label": `Notify for ${name}`, checked, onChange: (event) => update(id, event.target.checked) }));
      }),
    );
  }

  ctx.settingsCards.register({ id: "channels", title: "Channel notifications", component: Settings });
}
