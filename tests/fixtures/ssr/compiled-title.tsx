import { Label } from "./compiled-label.tsx?hydro-ssr=Label";
import { formatTitle } from "./compiled-data.mjs";

export function Title({ title }: { title: string }) {
  return (
    <h1 data-compiled="">
      <Label>
        <em>{formatTitle(title)}</em>
        {" <tail>"}
      </Label>
    </h1>
  );
}
