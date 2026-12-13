/**
 * Shared UI primitives (extracted from the 2.14.3 panel). Everything
 * server-supplied is rendered via textContent (never innerHTML): item
 * names are untrusted input here.
 */

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function row(parent: HTMLElement, key: string, value: string, strong = false): void {
  const r = el("div", "ts-row");
  r.append(el("span", "k", key), el("span", "v", value));
  if (strong) r.classList.add("ts-total");
  parent.appendChild(r);
}

export function chip(parent: HTMLElement, text: string, cls: string): void {
  parent.appendChild(el("span", `chip ${cls}`, text));
}

export function confidenceChipClass(c: string): string {
  return c === "complete" ? "good" : c === "partial" ? "warn" : "bad";
}

export function liquidityChipClass(t: string): string {
  return t === "strong" ? "good" : t === "moderate" ? "accent" : t === "limited" ? "warn" : "bad";
}
