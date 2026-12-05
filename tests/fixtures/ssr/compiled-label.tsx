export function Label({ children }: { children: unknown[] }) {
  return <span data-count={children.length}>{children}</span>;
}
