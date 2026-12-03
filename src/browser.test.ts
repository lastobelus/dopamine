import { describe, expect, it } from "vite-plus/test";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { setImmediate } from "node:timers/promises";

describe("hub list links", () => {
  it("renders one stretchable dashboard link with independent controls in tab order", async () => {
    class Element {
      readonly tag: string;
      children: Element[] = [];
      dataset = {};
      className = "";
      classList = { add() {} };
      href = "";
      textContent = "";
      attributes: Record<string, string> = {};
      constructor(tag: string) {
        this.tag = tag;
      }
      append(...children: Element[]) {
        this.children.push(...children);
      }
      setAttribute(name: string, value: string) {
        this.attributes[name] = value;
      }
      addEventListener() {}
    }
    const source = await readFile(new URL("../web/hub.js", import.meta.url), "utf8");
    const { renderRow, renderQuestion } = runInNewContext(
      `${source}\n({ renderRow, renderQuestion })`,
      {
        document: {
          createElement: (tag: string) => new Element(tag),
          createElementNS: (_namespace: string, tag: string) => new Element(tag),
          querySelector: () => new Element("div"),
        },
        location: { search: "" },
        URLSearchParams,
        AbortSignal,
        fetch: () => new Promise(() => {}),
        setInterval() {},
      },
    );
    const dashboard = {
      d: {
        manifest: { title: "Example", machine: "workstation", owner: { title: "Owner" } },
        url: "http://hub.localhost/d/example--workstation",
        ownerThreadUrl: "t3-thread://v2/environment/thread",
        updatedAt: new Date().toISOString(),
      },
      questions: [{ key: "first" }],
      health: "down",
    };
    const controls = (node: Element): Element[] =>
      ["a", "button"].includes(node.tag) ? [node] : node.children.flatMap(controls);
    const rowControls = controls(renderRow(dashboard));
    expect(rowControls).toHaveLength(4);
    const [title, owner, copy, remove] = rowControls;
    expect(title).toMatchObject({
      tag: "a",
      className: "row-link",
      href: dashboard.d.url,
      title: "1 open question",
    });
    expect(title!.children).toMatchObject([{ tag: "span", textContent: "Example" }]);
    expect(owner).toMatchObject({ tag: "a", href: dashboard.d.ownerThreadUrl });
    expect(copy).toMatchObject({ tag: "button", attributes: { "aria-label": "Copy link" } });
    expect(remove).toMatchObject({ tag: "button", attributes: { "aria-label": "Remove" } });
    const question = renderQuestion({
      ...dashboard,
      key: "first",
      item: { at: dashboard.d.updatedAt, value: { title: "An example question" } },
    });
    expect(controls(question).map(({ className, href }) => [className, href])).toEqual([
      ["", dashboard.d.url],
      ["owner-link", dashboard.d.ownerThreadUrl],
      ["answer", dashboard.d.url],
    ]);
  });
});

describe("shell framing changes", () => {
  it("applies a prohibition discovered after an outage without reloading an unchanged frame", async () => {
    const nodes: Record<string, Record<string, unknown>> = {};
    const navigations: string[] = [];
    const refreshes: string[] = [];
    const contentWindow = {
      postMessage: (message: { type: string }, origin: string) =>
        refreshes.push(`${message.type} ${origin}`),
    };
    const frame: Record<string, unknown> = { hidden: true, contentWindow, addEventListener() {} };
    Object.defineProperty(frame, "src", {
      set: (value: string) => {
        navigations.push(value);
      },
    });
    nodes["#dashboard"] = frame;
    const timers: (() => void)[] = [];
    const events: Record<string, (event: unknown) => void> = {};
    const initial = Promise.withResolvers<void>();
    let reads = 0;
    const location = { pathname: "/d/example--worker", search: "", hash: "" };
    let allowed = true,
      address = "http://example.localhost/#/reports";
    runInNewContext(await readFile(new URL("../web/shell.js", import.meta.url), "utf8"), {
      document: {
        querySelector: (selector: string) =>
          (nodes[selector] ??= {
            hidden: true,
            removeAttribute(name: string) {
              delete nodes[selector]![name];
            },
            addEventListener(name: string, callback: () => void) {
              if (selector === "#refresh") events[name] = callback;
            },
          }),
      },
      location,
      history: {
        replaceState(_state: unknown, _unused: string, target: string) {
          const url = new URL(target, "http://hub.localhost");
          location.search = url.search;
          location.hash = url.hash;
        },
      },
      URL,
      URLSearchParams,
      AbortSignal,
      addEventListener: (name: string, callback: (event: unknown) => void) => {
        events[name] = callback;
      },
      setInterval: (callback: () => void) => timers.push(callback),
      async fetch() {
        if (++reads === 1) await initial.promise;
        return {
          ok: true,
          json: async () => ({
            manifest: { kind: "url", url: address, title: "Example" },
            updatedAt: new Date().toISOString(),
            status: allowed ? "unreachable" : "reachable",
            frameAllowed: allowed,
          }),
        };
      },
    });
    await setImmediate();
    events.click!(undefined);
    await setImmediate();
    expect(reads).toBe(1);
    initial.resolve();
    await setImmediate();
    expect(reads).toBe(2);
    expect(timers).toHaveLength(0);
    expect(navigations).toHaveLength(1);
    expect(navigations[0]).toBe(address);
    expect(nodes["#direct"]!.href).toBe(address);
    events.message!({
      source: contentWindow,
      origin: "http://example.localhost",
      data: { type: "dopamine:location", url: "http://example.localhost/" },
    });
    expect(nodes["#direct"]!.href).toBe("http://example.localhost/");
    events.click!(undefined);
    await setImmediate();
    expect(navigations).toHaveLength(1);
    // The strip's Refresh also asks the framed page to read its data again.
    expect(refreshes).toEqual(["dopamine:refresh http://example.localhost"]);
    allowed = false;
    events.click!(undefined);
    await setImmediate();
    expect(frame.hidden).toBe(true);
    expect(nodes["#blocked"]!.hidden).toBe(false);
    expect(nodes["#outside"]!.href).toBe("http://example.localhost/");
    allowed = true;
    events.click!(undefined);
    await setImmediate();
    expect(frame.hidden).toBe(false);
    expect(nodes["#blocked"]!.hidden).toBe(true);
    expect(navigations).toHaveLength(2);
    location.search = "?dopamine-path=%2Fold&tab=previous";
    location.hash = "#old";
    address = "http://new-site.localhost/new?tab=current";
    events.click!(undefined);
    await setImmediate();
    expect(navigations.at(-1)).toBe(address);
    expect(navigations).toHaveLength(3);
    events.click!(undefined);
    await setImmediate();
    expect(navigations).toHaveLength(3);
    address = "http://new-site.localhost/reports?tab=reports";
    events.click!(undefined);
    await setImmediate();
    expect(navigations.at(-1)).toBe(address);
    events.message!({
      source: contentWindow,
      origin: "http://new-site.localhost",
      data: { type: "dopamine:location", url: "http://new-site.localhost/" },
    });
    expect(new URLSearchParams(location.search).get("dopamine-path")).toBe("/");
    expect(nodes["#direct"]!.href).toBe("http://new-site.localhost/");
    allowed = false;
    events.click!(undefined);
    await setImmediate();
    allowed = true;
    events.click!(undefined);
    await setImmediate();
    expect(navigations.at(-1)).toBe("http://new-site.localhost/");
  });
});

describe("page subscription", () => {
  it("reads on Refresh without polling or accepting a failed render's ETag", async () => {
    const timers: (() => Promise<void>)[] = [];
    const headers: unknown[] = [];
    const view: {
      dopamine?: {
        subscribe: (callback: () => void, error: () => void) => () => void;
        watchRequests: (callback: () => void, error: () => void) => () => void;
      };
      dispatchEvent: () => void;
    } = { dispatchEvent() {} };
    let click!: () => void;
    const status = { textContent: "", setAttribute() {} };
    let now = Date.now();
    const location = { href: "http://example--workstation.hub.localhost/", search: "" };
    await runInNewContext(await readFile(new URL("../web/dopamine.js", import.meta.url), "utf8"), {
      window: view,
      parent: view,
      location,
      URL,
      URLSearchParams,
      AbortSignal,
      Date: class extends Date {
        static override now() {
          return now;
        }
      },
      history: { pushState() {}, replaceState() {} },
      addEventListener() {},
      Event,
      document: {
        addEventListener() {},
        body: { prepend() {} },
        createElement(tag: string) {
          if (tag === "span") return status;
          return {
            style: {},
            setAttribute() {},
            append() {},
            addEventListener(_event: string, callback: () => void) {
              click = callback;
            },
          };
        },
      },
      setTimeout(callback: () => Promise<void>) {
        timers.push(callback);
        return timers.length;
      },
      clearTimeout() {},
      async fetch(path: string, options?: { headers?: unknown }) {
        if (path === "/dopamine-meta.json")
          return {
            ok: true,
            json: async () => ({ shell: "http://hub.localhost/d/example--workstation" }),
          };
        if (path === "/api/actions") return { ok: true, json: async () => ({ requests: [] }) };
        headers.push(options?.headers);
        return {
          ok: true,
          status: 200,
          headers: { get: () => '"2"' },
          json: async () => ({ rev: 2, collections: {} }),
        };
      },
    });
    let calls = 0,
      errors = 0;
    const unsubscribe = view.dopamine!.subscribe(
      () => {
        calls++;
        if (calls === 1) throw new Error("Temporary render failure");
      },
      () => {
        errors++;
      },
    );
    await setImmediate();
    expect(errors).toBe(1);
    expect(calls).toBe(1);
    expect(timers).toHaveLength(0);
    expect(status.textContent).toBe("Refresh needed");
    click();
    await setImmediate();
    expect(calls).toBe(2);
    expect(headers[1]).toEqual({});
    expect(status.textContent).toMatch(/^Checked at /);
    expect(timers).toHaveLength(1);
    now += 60_000;
    await timers.shift()!();
    expect(status.textContent).toBe("Stale snapshot");
    expect(headers).toHaveLength(2);
    click();
    await setImmediate();
    expect(headers[2]).toEqual({ "If-None-Match": '"2"' });
    expect(calls).toBe(2);
    now += 60_000;
    view.dopamine!.watchRequests(
      () => {},
      () => {},
    );
    await setImmediate();
    expect(status.textContent).toBe("Stale snapshot");
    unsubscribe();
  });
});

describe("page metadata recovery", () => {
  it("recovers from an initial metadata outage and preserves external-link navigation", async () => {
    const events: Record<string, (event: unknown) => void> = {};
    const timers: (() => void)[] = [];
    const messages: { message: { type: string; url: string }; origin: string }[] = [];
    const view: Record<string, unknown> = {};
    const parent = {
      postMessage: (message: { type: string; url: string }, origin: string) =>
        messages.push({ message, origin }),
    };
    const location = {
      href: "http://example--workstation.hub.localhost/",
      search: "",
      pathname: "/",
      hash: "",
    };
    let requests = 0;
    runInNewContext(await readFile(new URL("../web/dopamine.js", import.meta.url), "utf8"), {
      window: view,
      parent,
      location,
      URL,
      URLSearchParams,
      AbortSignal,
      history: { pushState() {}, replaceState() {} },
      addEventListener() {},
      document: {
        addEventListener: (name: string, callback: (event: unknown) => void) => {
          events[name] = callback;
        },
      },
      setTimeout(callback: () => void) {
        timers.push(callback);
      },
      clearTimeout() {},
      async fetch() {
        requests++;
        return requests === 1
          ? { ok: false, status: 503 }
          : {
              ok: true,
              json: async () => ({ shell: "http://hub.localhost/d/example--workstation" }),
            };
      },
    });
    await setImmediate();
    location.href = "http://example--workstation.hub.localhost/details.html?tab=two#details";
    const anchor = {
      href: "t3-thread://v1/environment/thread",
      target: "",
      hasAttribute: () => false,
    };
    let prevented = false;
    const click = {
      button: 0,
      target: { closest: () => anchor },
      preventDefault: () => {
        prevented = true;
      },
    };
    events.click!(click);
    expect(prevented).toBe(false);
    expect(anchor.target).toBe("_blank");
    await setImmediate();
    timers.shift()!();
    expect(requests).toBe(2);
    expect(messages).toContainEqual({
      message: { type: "dopamine:location", url: location.href },
      origin: "http://hub.localhost",
    });
    events.click!(click);
    expect(prevented).toBe(true);
    expect(messages.at(-1)).toEqual({
      message: { type: "dopamine:open", url: anchor.href },
      origin: "http://hub.localhost",
    });
  });
});

async function shell(search = "") {
  type Node = Record<string, any>;
  const nodes: Record<string, Node> = {};
  const listeners: Record<string, Record<string, () => void>> = {};
  const node = (selector: string): Node =>
    (nodes[selector] ??= {
      hidden: true,
      disabled: false,
      open: false,
      textContent: "",
      children: [] as Node[],
      removeAttribute() {},
      replaceChildren(...children: Node[]) {
        this.children = children;
      },
      addEventListener(name: string, callback: () => void) {
        (listeners[selector] ??= {})[name] = callback;
      },
      showModal() {
        this.open = true;
      },
      close() {
        this.open = false;
        listeners[selector]?.close?.();
      },
    });
  const posted: { message: unknown; origin: string }[] = [];
  const contentWindow = {
    postMessage: (message: unknown, origin: string) => posted.push({ message, origin }),
  };
  nodes["#dashboard"] = {
    hidden: true,
    contentWindow,
    addEventListener(name: string, callback: () => void) {
      (listeners["#dashboard"] ??= {})[name] = callback;
    },
  };
  const events: Record<string, (event: unknown) => void> = {};
  const delayed: (() => void)[] = [];
  const requests: { path: string; init?: { method?: string; body?: string } }[] = [];
  const location = { pathname: "/d/example--workstation", search, hash: "" };
  const hostile = '<img src=x onerror="alert(1)">';
  const stored = {
    request: {
      requestId: "r-0123456789abcdef",
      label: "Ship",
      target: { collection: "needs", key: "q1" },
      payload: { answer: hostile },
      at: "2026-11-20T20:00:00.000Z",
      state: "awaiting-confirmation",
      transport: "awaiting-confirmation",
    },
    dashboard: { key: "example--workstation", title: hostile, machine: "workstation" },
    item: hostile,
    handler: "thread handler",
  };
  runInNewContext(await readFile(new URL("../web/shell.js", import.meta.url), "utf8"), {
    document: {
      querySelector: node,
      createElement: (tag: string) => ({ tag, textContent: "" }),
    },
    location,
    history: {
      replaceState(_state: unknown, _unused: string, target: string) {
        location.search = new URL(target, "http://hub.localhost").search;
      },
    },
    URL,
    URLSearchParams,
    AbortSignal,
    Intl,
    addEventListener: (name: string, callback: (event: unknown) => void) => {
      events[name] = callback;
    },
    setInterval() {},
    setTimeout(callback: () => void) {
      delayed.push(callback);
    },
    async fetch(path: string, init?: { method?: string; body?: string }) {
      requests.push({ path, ...(init ? { init } : {}) });
      if (path.startsWith("/api/shell/"))
        return {
          ok: true,
          json: async () => ({
            manifest: { kind: "page", title: "Example", machine: "workstation" },
            origin: "http://example--workstation.hub.localhost",
            updatedAt: new Date().toISOString(),
            status: "fresh",
            frameAllowed: true,
          }),
        };
      if (init?.method === "POST")
        return {
          ok: true,
          json: async () => ({ request: { ...stored.request, state: "queued" } }),
        };
      return { ok: true, json: async () => stored };
    },
  });
  await setImmediate();
  return {
    nodes,
    listeners,
    events,
    delayed,
    requests,
    posted,
    contentWindow,
    location,
    hostile,
  };
}

describe("shell confirmation", () => {
  it("draws the stored request as text and enables Confirm only after a pause", async () => {
    const view = await shell();
    view.events.message!({
      source: view.contentWindow,
      origin: "http://example--workstation.hub.localhost",
      data: { type: "dopamine:confirm", requestId: "r-0123456789abcdef" },
    });
    await setImmediate();
    const dialog = view.nodes["#confirm"]!;
    expect(dialog.open).toBe(true);
    const fields = view.nodes["#confirm-fields"]!.children as {
      tag: string;
      textContent: string;
    }[];
    expect(
      fields.filter((field) => field.tag === "dd").map((field) => field.textContent),
    ).toContain(`${view.hostile} · workstation`);
    expect(fields.every((field) => !("innerHTML" in field))).toBe(true);
    expect(view.nodes["#confirm-ok"]!.disabled).toBe(true);
    view.delayed.shift()!();
    expect(view.nodes["#confirm-ok"]!.disabled).toBe(false);
    view.listeners["#confirm-ok"]!.click!();
    await setImmediate();
    const post = view.requests.at(-1)!;
    expect(post.path).toBe("/api/confirm/example--workstation/r-0123456789abcdef");
    expect(JSON.parse(post.init!.body!)).toEqual({ decision: "confirm" });
    expect(dialog.open).toBe(false);
    expect(view.posted).toEqual([
      {
        message: { type: "dopamine:confirmed", requestId: "r-0123456789abcdef", state: "queued" },
        origin: "http://example--workstation.hub.localhost",
      },
    ]);
  });

  it("ignores confirmation messages from anything but its own frame", async () => {
    const view = await shell();
    view.events.message!({
      source: {},
      origin: "http://example--workstation.hub.localhost",
      data: { type: "dopamine:confirm", requestId: "r-0123456789abcdef" },
    });
    view.events.message!({
      source: view.contentWindow,
      origin: "http://other.hub.localhost",
      data: { type: "dopamine:confirm", requestId: "r-0123456789abcdef" },
    });
    await setImmediate();
    expect(view.nodes["#confirm"]?.open ?? false).toBe(false);
  });

  it("opens the box for a direct-mode confirmation and drops the parameter", async () => {
    const view = await shell("?dopamine-confirm=r-0123456789abcdef&dopamine-path=%2Fdetails");
    await setImmediate();
    expect(view.nodes["#confirm"]!.open).toBe(true);
    expect(new URLSearchParams(view.location.search).get("dopamine-confirm")).toBeNull();
    expect(new URLSearchParams(view.location.search).get("dopamine-path")).toBe("/details");
  });
});

describe("shell snapshot state", () => {
  it("shows its own frame's snapshot state and refreshes the page with the strip", async () => {
    const view = await shell();
    const checked = view.nodes["#checked"]!;
    expect(checked.textContent).toMatch(/^Checked at /);
    const send = (
      data: unknown,
      origin = "http://example--workstation.hub.localhost",
      source: unknown = view.contentWindow,
    ) => view.events.message!({ source, origin, data });
    send({ type: "dopamine:read-state", state: "stale" });
    expect(checked.textContent).toBe("Stale snapshot");
    // The strip formats the text itself; a page can't put its own words there.
    for (const data of [
      { type: "dopamine:read-state", state: "toString" },
      { type: "dopamine:read-state", state: "Anything a page writes" },
      { type: "dopamine:read-state", state: "fresh" },
      { type: "dopamine:read-state", state: "failed", at: 1 },
    ])
      send(data);
    send({ type: "dopamine:read-state", state: "failed" }, "http://other.hub.localhost");
    send({ type: "dopamine:read-state", state: "failed" }, undefined, {});
    expect(checked.textContent).toBe("Stale snapshot");
    // A new document in the frame starts without the old page's state.
    view.listeners["#dashboard"]!.load!();
    expect(checked.textContent).toMatch(/^Checked at /);
    send({ type: "dopamine:read-state", state: "failed" });
    expect(checked.textContent).toBe("Refresh needed");
    send({ type: "dopamine:read-state", state: "fresh", at: Date.now() });
    expect(checked.textContent).toMatch(/^Checked at /);
    view.listeners["#refresh"]!.click!();
    await setImmediate();
    expect(view.posted).toContainEqual({
      message: { type: "dopamine:refresh" },
      origin: "http://example--workstation.hub.localhost",
    });
  });
});

describe("page actions", () => {
  it("hands its snapshot state and Refresh to the shell when framed", async () => {
    const view: {
      dopamine?: { subscribe: (callback: () => void, error: () => void) => void };
      dispatchEvent: () => void;
    } = { dispatchEvent() {} };
    const posted: { message: { type: string }; origin: string }[] = [];
    const shellWindow = {
      postMessage: (message: { type: string }, origin: string) => posted.push({ message, origin }),
    };
    const listeners: Record<string, (event: unknown) => void> = {};
    let reads = 0;
    let prepended = 0;
    runInNewContext(await readFile(new URL("../web/dopamine.js", import.meta.url), "utf8"), {
      window: view,
      parent: shellWindow,
      location: { href: "http://example--workstation.hub.localhost/", search: "", pathname: "/" },
      URL,
      URLSearchParams,
      AbortSignal,
      crypto,
      Event,
      history: { pushState() {}, replaceState() {} },
      addEventListener: (name: string, callback: (event: unknown) => void) => {
        listeners[name] = callback;
      },
      document: {
        addEventListener() {},
        body: {
          prepend() {
            prepended++;
          },
        },
      },
      setTimeout() {},
      clearTimeout() {},
      async fetch(path: string) {
        if (path === "/dopamine-meta.json")
          return { ok: true, json: async () => ({ shell: "http://hub.localhost/d/x--y" }) };
        reads++;
        return {
          ok: true,
          status: 200,
          headers: { get: () => `"${reads}"` },
          json: async () => ({ rev: reads, collections: {} }),
        };
      },
    });
    view.dopamine!.subscribe(
      () => {},
      () => {},
    );
    await setImmediate();
    expect(prepended).toBe(0);
    const states = posted.filter((post) => post.message.type === "dopamine:read-state");
    expect(states[0]).toEqual({
      message: { type: "dopamine:read-state", state: "pending" },
      origin: "http://hub.localhost",
    });
    expect(states.at(-1)).toEqual({
      message: { type: "dopamine:read-state", state: "fresh", at: expect.any(Number) },
      origin: "http://hub.localhost",
    });
    expect(reads).toBe(1);
    const refresh = (source: unknown, origin: string) =>
      listeners.message!({ source, origin, data: { type: "dopamine:refresh" } });
    refresh(shellWindow, "http://other.localhost");
    refresh({}, "http://hub.localhost");
    await setImmediate();
    expect(reads).toBe(1);
    refresh(shellWindow, "http://hub.localhost");
    await setImmediate();
    expect(reads).toBe(2);
  });
  it("still takes the shell's Refresh after its first metadata read failed", async () => {
    const view: {
      dopamine?: { subscribe: (callback: () => void, error: () => void) => void };
      dispatchEvent: () => void;
    } = { dispatchEvent() {} };
    const shellWindow = { postMessage() {} };
    const listeners: Record<string, (event: unknown) => void> = {};
    let down = true;
    let reads = 0;
    runInNewContext(await readFile(new URL("../web/dopamine.js", import.meta.url), "utf8"), {
      window: view,
      parent: shellWindow,
      location: { href: "http://example--workstation.hub.localhost/", search: "", pathname: "/" },
      URL,
      URLSearchParams,
      AbortSignal,
      crypto,
      Event,
      history: { pushState() {}, replaceState() {} },
      addEventListener: (name: string, callback: (event: unknown) => void) => {
        listeners[name] = callback;
      },
      document: { addEventListener() {} },
      setTimeout() {},
      clearTimeout() {},
      async fetch(path: string) {
        if (path !== "/dopamine-meta.json") reads++;
        if (down) return { ok: false, status: 502, json: async () => ({}) };
        if (path === "/dopamine-meta.json")
          return { ok: true, json: async () => ({ shell: "http://hub.localhost/d/x--y" }) };
        return {
          ok: true,
          status: 200,
          headers: { get: () => `"${reads}"` },
          json: async () => ({ rev: reads, collections: {} }),
        };
      },
    });
    view.dopamine!.subscribe(
      () => {},
      () => {},
    );
    await setImmediate();
    expect(reads).toBe(1);
    down = false;
    const refresh = (origin: string) =>
      listeners.message!({ source: shellWindow, origin, data: { type: "dopamine:refresh" } });
    refresh("http://other.localhost");
    await setImmediate();
    expect(reads).toBe(1);
    refresh("http://hub.localhost");
    await setImmediate();
    await setImmediate();
    expect(reads).toBe(2);
  });

  it("resends the same click after a hub failure, so a recorded click is not sent twice", async () => {
    const view: { dopamine?: { act: (...args: unknown[]) => Promise<{ requestId: string }> } } = {};
    const posts: string[] = [];
    runInNewContext(await readFile(new URL("../web/dopamine.js", import.meta.url), "utf8"), {
      window: view,
      parent: view,
      location: { href: "http://example--workstation.hub.localhost/", search: "", pathname: "/" },
      URL,
      URLSearchParams,
      AbortSignal,
      crypto,
      history: { pushState() {}, replaceState() {} },
      addEventListener() {},
      document: { addEventListener() {} },
      setTimeout: (callback: () => void) => callback(),
      clearTimeout() {},
      async fetch(path: string, options?: { body?: string }) {
        if (path === "/dopamine-meta.json")
          return { ok: true, json: async () => ({ shell: "http://hub.localhost/d/x--y" }) };
        posts.push(options!.body!);
        return posts.length === 1
          ? { ok: false, status: 502, json: async () => ({ error: "Peer deadline exceeded" }) }
          : {
              ok: true,
              status: 200,
              json: async () => ({ request: { requestId: "r-1", state: "queued" } }),
            };
      },
    });
    const request = await view.dopamine!.act("decide", { collection: "c", key: "k", itemRev: 1 });
    expect(request.requestId).toBe("r-1");
    expect(posts).toHaveLength(2);
    expect(JSON.parse(posts[0]!).clickId).toBe(JSON.parse(posts[1]!).clickId);
  });
  it("sends the revision the page rendered, not one whose render failed", async () => {
    const view: {
      dopamine?: {
        subscribe: (callback: (data: { rev: number }) => void, error: () => void) => void;
        act: (...args: unknown[]) => Promise<unknown>;
        refresh: () => Promise<void>;
      };
      dispatchEvent: () => void;
    } = { dispatchEvent() {} };
    const timers: (() => Promise<void>)[] = [];
    const posts: string[] = [];
    let rev = 1;
    runInNewContext(await readFile(new URL("../web/dopamine.js", import.meta.url), "utf8"), {
      window: view,
      parent: view,
      location: { href: "http://example--workstation.hub.localhost/", search: "", pathname: "/" },
      URL,
      URLSearchParams,
      AbortSignal,
      crypto,
      Event,
      history: { pushState() {}, replaceState() {} },
      addEventListener() {},
      document: { addEventListener() {} },
      setTimeout(callback: () => Promise<void>) {
        timers.push(callback);
      },
      clearTimeout() {},
      async fetch(path: string, options?: { body?: string }) {
        if (path === "/dopamine-meta.json")
          return { ok: true, json: async () => ({ shell: "http://hub.localhost/d/x--y" }) };
        if (path === "/api/act") {
          posts.push(options!.body!);
          return { ok: true, status: 202, json: async () => ({ request: { state: "queued" } }) };
        }
        if (path === "/api/actions")
          return {
            ok: true,
            status: 200,
            json: async () => ({ requests: [{ state: "failed" }, { state: "unresolved" }] }),
          };
        const items = { k: { rev } };
        return {
          ok: true,
          status: 200,
          headers: { get: () => `"${rev}"` },
          json: async () => ({ rev, collections: { c: { rev, order: ["k"], items } } }),
        };
      },
    });
    view.dopamine!.subscribe(
      (data) => {
        if (data.rev === 2) throw new Error("Render failed");
      },
      () => {},
    );
    await setImmediate();
    rev = 2;
    await view.dopamine!.refresh();
    // Data fetched but not rendered does not change what a click carries either.
    await (view.dopamine as unknown as { data: () => Promise<unknown> }).data();
    await view.dopamine!.act("decide", { collection: "c", key: "k" });
    expect(JSON.parse(posts[0]!).target.itemRev).toBe(1);
    // A request list that failed to draw is drawn again on the next Refresh.
    let draws = 0;
    (
      view.dopamine as unknown as {
        watchRequests: (callback: () => void, error: () => void) => void;
      }
    ).watchRequests(
      () => {
        draws++;
        if (draws === 1) throw new Error("Draw failed");
      },
      () => {},
    );
    await setImmediate();
    expect(timers).toHaveLength(0);
    await view.dopamine!.refresh();
    expect(draws).toBe(2);
  });
});
