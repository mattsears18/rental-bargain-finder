/**
 * Runs in the page's own JavaScript world at document_start. It only LISTENS: when Zillow's page receives its own search
 * response (async-create-search-page-state, the request behind a map pan, zoom or filter change), a copy of that response
 * body (and the search it asked for) is handed to the extension. It never makes, changes, repeats or blocks a request, and never touches the response
 * the page sees. Nothing is sent anywhere except to the extension's content script on the same page.
 */
(() => {
  const TAG = "bargain-finder:search-response";
  const wanted = (url: unknown) => typeof url === "string" && /async-create-search-page-state|GetSearchPageState/i.test(url);
  const REQ = "bargain-finder:search-request";
  // A copy of the search the page itself is asking for (its query state), so "Scan all pages" pages through the same search.
  const postRequest = (body: unknown) => {
    if (typeof body === "string" && body.length > 2 && body.length < 200_000) window.postMessage({ [REQ]: body }, window.location.origin);
  };
  const post = (text: unknown) => {
    if (typeof text === "string" && text.length > 2 && text.length < 30_000_000) window.postMessage({ [TAG]: text }, window.location.origin);
  };

  try {
    const realFetch = window.fetch;
    // A Proxy keeps fetch looking and behaving exactly like the native function.
    window.fetch = new Proxy(realFetch, {
      apply(target, thisArg, args: Parameters<typeof fetch>) {
        const result = Reflect.apply(target, thisArg, args) as Promise<Response>;
        try {
          const input = args[0];
          const url = typeof input === "string" ? input : input instanceof URL ? input.href : (input as Request | undefined)?.url;
          if (wanted(url)) {
            postRequest((args[1] as RequestInit | undefined)?.body);
            result
              .then((res) => {
                if (res.ok) void res.clone().text().then(post, () => undefined);
              })
              .catch(() => undefined);
          }
        } catch {
          // never interfere with the page
        }
        return result;
      },
    });
  } catch {
    // fetch not patchable: skip
  }

  try {
    const urls = new WeakMap<XMLHttpRequest, string>();
    const proto = XMLHttpRequest.prototype;
    proto.open = new Proxy(proto.open, {
      apply(target, thisArg, args: unknown[]) {
        try {
          urls.set(thisArg as XMLHttpRequest, String(args[1]));
        } catch {
          // ignore
        }
        return Reflect.apply(target, thisArg, args);
      },
    });
    proto.send = new Proxy(proto.send, {
      apply(target, thisArg, args: unknown[]) {
        try {
          const xhr = thisArg as XMLHttpRequest;
          if (wanted(urls.get(xhr))) {
            postRequest(args[0]);
            xhr.addEventListener("load", () => {
              if (xhr.status >= 200 && xhr.status < 300 && (xhr.responseType === "" || xhr.responseType === "text")) post(xhr.responseText);
            });
          }
        } catch {
          // ignore
        }
        return Reflect.apply(target, thisArg, args);
      },
    });
  } catch {
    // XHR not patchable: skip
  }
})();
