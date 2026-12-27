import { useState } from 'react';

export const PASSWORD_RULE = 'At least 12 characters. Three or four unrelated words are easy to remember and hard to guess.';

/** A password box that can show what was typed, so that nobody has to type a new one twice. */
export function PasswordField({
  id,
  label,
  hint,
  value,
  onChange,
  kind,
  autoFocus,
}: {
  id: string;
  label: string;
  hint?: string;
  value: string;
  onChange: (value: string) => void;
  /** What the browser may fill in: the password already saved, a new one, or nothing of theirs at all. */
  kind: 'current-password' | 'new-password' | 'off';
  autoFocus?: boolean;
}) {
  const [shown, setShown] = useState(false);
  return (
    <div className="field">
      <label className="label" htmlFor={id}>
        {label}
      </label>
      <div className="password">
        <input
          id={id}
          className="input"
          type={shown ? 'text' : 'password'}
          autoComplete={kind}
          autoCapitalize="none"
          spellCheck={false}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          aria-describedby={hint ? `${id}-hint` : undefined}
          autoFocus={autoFocus}
          required
        />
        <button
          type="button"
          className="btn btn--sm btn--ghost"
          aria-label={shown ? 'Hide the password' : 'Show the password'}
          onClick={() => setShown(!shown)}
        >
          {shown ? 'Hide' : 'Show'}
        </button>
      </div>
      {hint && (
        <div className="field__hint" id={`${id}-hint`}>
          {hint}
        </div>
      )}
    </div>
  );
}
