export function StaticHeading({ title }: { title: string }) {
  return <h1 data-compiled-shell="">{title}</h1>;
}

export function DOMCaption() {
  const caption = <p>DOM fallback</p>;
  caption.setAttribute("data-dom-caption", "");
  return caption;
}
