export function Title({ title }: { title: string }) {
  const heading = <h2>{title}</h2>;
  heading.setAttribute("data-dom", "");
  return heading;
}
