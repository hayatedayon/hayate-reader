// テストで章の文書を作る (jsdom の上で)。

/**
 * 文書の body を `html` にする。本文は DOMParser で解析してから移す (画面のコードと同じく、
 * 文字列を innerHTML に入れない)
 */
export function setBody(doc: Document, html: string) {
  const parsed = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html");
  doc.body.replaceChildren(...[...parsed.body.childNodes].map((node) => doc.importNode(node, true)));
}
