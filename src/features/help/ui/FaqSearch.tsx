import type { KeyboardEventHandler } from "react";
import { translate } from "../../../shared/lib/i18n";
import { Glyph } from "../../../shared/ui";

interface FaqSearchProps {
  query: string;
  onChange: (query: string) => void;
  onKeyDown?: KeyboardEventHandler<HTMLInputElement>;
}

export function FaqSearch({ query, onChange, onKeyDown }: FaqSearchProps) {
  const label = translate("Search questions");
  return (
    <label className="faq-search">
      <Glyph name="search" size={14} />
      <input
        type="search"
        autoFocus
        value={query}
        placeholder={label}
        aria-label={label}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={onKeyDown}
      />
    </label>
  );
}
