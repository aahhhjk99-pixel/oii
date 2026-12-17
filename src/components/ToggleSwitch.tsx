/** Accessible on/off switch used across permissions, notifications and account settings. */
export function ToggleSwitch({ checked, onChange, disabled, label }: { checked: boolean; onChange: (value: boolean) => void; disabled?: boolean; label?: string }) {
  return (
    <button
      type="button" role="switch" aria-checked={checked} aria-label={label}
      disabled={disabled}
      className={`toggle-switch ${checked ? 'toggle-on' : ''}`}
      onClick={(event) => { event.preventDefault(); event.stopPropagation(); onChange(!checked); }}
    ><span /></button>
  );
}
