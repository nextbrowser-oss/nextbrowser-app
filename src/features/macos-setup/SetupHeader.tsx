import { useState } from "react";
import { languageNames } from "../../shared/lib/i18n";
import { Button, Glyph, Popover, Select } from "../../shared/ui";

const languageOptions = Object.entries(languageNames).map(([value, label]) => ({ value, label }));

export function SetupHeader({ lang, onLanguage, onHelp, t }: {
  lang: string;
  onLanguage: (lang: string) => void;
  onHelp: (contact: string) => void;
  t: (key: string) => string;
}) {
  const [help, setHelp] = useState(false);
  return <header className="setup-header">
    <div className="setup-brand"><span aria-hidden="true" className="setup-mark" />Nextbrowser</div>
    <div className="setup-tools">
      <Popover label={t("Need help?")} open={help} onOpenChange={setHelp} align="end" className="setup-help-menu"
        trigger={props => <Button {...props} className="setup-caption">{t("Need help?")}</Button>}>
        {[["email", t("Email support"), "support@nextbrowser.com"], ["discord", "Discord", "discord.com/invite/gHXEvkGXnz"]].map(([id, label, address]) =>
          <Button key={id} onClick={() => { setHelp(false); onHelp(id); }}><strong>{label}</strong><span>{address}</span></Button>)}
      </Popover>
      <Select label={t("Interface language")} value={lang} onChange={onLanguage}
        triggerContent={<><span>{languageOptions.find(option => option.value === lang)?.label}</span><Glyph name="chevron-down" size={13} /></>}
        options={languageOptions.map(option => option.value === lang
          ? { ...option, decoration: <span className="setup-selected-language">✓</span> } : option)} />
    </div>
  </header>;
}
