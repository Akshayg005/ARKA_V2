import { useState, useId } from 'react'
import { Lock, Eye, EyeOff } from 'lucide-react'

/**
 * Password input with a reveal toggle.
 *
 * Typing a password blind is the single biggest cause of failed sign-ins, and
 * this audience includes older users on phone keyboards. The toggle is a real
 * button so it is reachable by keyboard, and it announces its state rather than
 * relying on the icon alone.
 */
function PasswordField({
    id,
    name = 'password',
    label = 'Password',
    value,
    onChange,
    placeholder,
    autoComplete = 'current-password',
    minLength,
    required = true,
    hint
}) {
    const [visible, setVisible] = useState(false)
    const generatedId = useId()
    const fieldId = id || `password-${generatedId}`

    return (
        <div className="field">
            <label className="label" htmlFor={fieldId}>{label}</label>

            <div className="input-affix">
                <Lock size={16} aria-hidden="true" />
                <input
                    id={fieldId}
                    // Switching type keeps the value intact; the browser simply
                    // stops masking it.
                    type={visible ? 'text' : 'password'}
                    name={name}
                    value={value}
                    onChange={onChange}
                    className="input"
                    style={{ paddingRight: '48px' }}
                    placeholder={placeholder}
                    autoComplete={autoComplete}
                    minLength={minLength}
                    required={required}
                />

                <button
                    type="button"
                    onClick={() => setVisible(v => !v)}
                    className="input-action"
                    aria-pressed={visible}
                    aria-label={visible ? 'Hide password' : 'Show password'}
                    title={visible ? 'Hide password' : 'Show password'}
                >
                    {visible
                        ? <EyeOff size={17} aria-hidden="true" />
                        : <Eye size={17} aria-hidden="true" />}
                </button>
            </div>

            {hint && (
                <p className="muted" style={{ fontSize: 'var(--text-xs)' }}>{hint}</p>
            )}
        </div>
    )
}

export default PasswordField
