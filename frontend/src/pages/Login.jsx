import { useState } from 'react'
import { useNavigate, useLocation, Link } from 'react-router-dom'
import { useAuth } from '../hooks/useAuth'
import PasswordField from '../components/PasswordField'
import PhotoPicker from '../components/PhotoPicker'
import { Mail, User, UserCheck, KeyRound, ArrowRight, Phone, LifeBuoy, HeartHandshake } from 'lucide-react'

const RELATIONSHIP_SUGGESTIONS = [
    'Daughter', 'Son', 'Spouse', 'Partner', 'Sibling', 'Parent',
    'Grandchild', 'Friend', 'Neighbour', 'Professional carer', 'Care home staff'
];

function Login() {
    const location = useLocation()
    const [isLogin, setIsLogin] = useState(true)
    const [error, setError] = useState('')
    // Seeded from navigation state so a completed password reset lands here
    // saying so, rather than dropping the user on a bare sign-in form with no
    // sign that anything worked.
    const [notice, setNotice] = useState(location.state?.notice || '')
    const [loading, setLoading] = useState(false)
    const [formData, setFormData] = useState({
        email: '',
        password: '',
        fullName: '',
        role: 'patient',
        caretakerCode: '',
        careRelationship: '',
        phone: '',
        emergencyContactName: '',
        emergencyContactPhone: ''
    })
    const [avatar, setAvatar] = useState('')
    const [fieldErrors, setFieldErrors] = useState({})

    const { signIn, signUp } = useAuth()
    const navigate = useNavigate()

    const handleChange = (e) => {
        setFormData({ ...formData, [e.target.name]: e.target.value })
        setError('')
    }

    const setRole = (role) => setFormData({ ...formData, role })

    /**
     * Signup-only checks the browser cannot express with `required` alone:
     * the photo is not a native form control, and the emergency contact is
     * only required for one of the two roles.
     */
    const validateSignup = () => {
        const errors = {}

        if (!avatar) {
            errors.avatar = 'A profile photo is required.'
        }

        if (formData.role === 'caretaker') {
            if (!formData.phone.trim()) {
                errors.phone = 'A phone number is required so the patient can call you.'
            }
        }

        if (formData.role === 'patient') {
            if (!formData.emergencyContactName.trim()) {
                errors.emergencyContactName = 'Please give a name for the emergency contact.'
            }
            if (!formData.emergencyContactPhone.trim()) {
                errors.emergencyContactPhone = 'Please give a phone number for the emergency contact.'
            }
        }

        setFieldErrors(errors)
        return Object.keys(errors).length === 0
    }

    const handleSubmit = async (e) => {
        e.preventDefault()

        if (!isLogin && !validateSignup()) {
            setError('Please complete the highlighted fields.')
            return
        }

        setLoading(true)
        setError('')
        setNotice('')

        try {
            if (isLogin) {
                const result = await signIn({
                    email: formData.email,
                    password: formData.password
                })

                if (result.session) {
                    const role = result.user.role || 'patient'
                    navigate(role === 'caretaker' ? '/dashboard' : '/patient')
                }
            } else {
                const isPatient = formData.role === 'patient'

                const result = await signUp({
                    email: formData.email,
                    password: formData.password,
                    fullName: formData.fullName,
                    role: formData.role,
                    caretakerCode: formData.caretakerCode,
                    careRelationship: !isPatient ? formData.careRelationship : undefined,
                    phone: formData.phone,
                    avatar,
                    // Omitted entirely for a caretaker, not merely left blank.
                    emergencyContactName: isPatient ? formData.emergencyContactName : undefined,
                    emergencyContactPhone: isPatient ? formData.emergencyContactPhone : undefined
                })

                if (result.session) {
                    navigate(result.user.role === 'caretaker' ? '/dashboard' : '/patient')
                } else {
                    setNotice('Account created. Check your email to verify, then sign in.')
                    setIsLogin(true)
                }
            }
        } catch (err) {
            console.error('Auth error:', err)
            setError(err.message)
        } finally {
            setLoading(false)
        }
    }

    const isPatientSignup = !isLogin && formData.role === 'patient'

    return (
        <main id="main" className="page">
            <div className="shell">
                <div
                    style={{
                        display: 'grid',
                        gap: 'var(--s16)',
                        gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))',
                        alignItems: 'start'
                    }}
                >
                    {/* Editorial column */}
                    <div style={{ paddingTop: 'var(--s4)' }}>
                        <p className="eyebrow eyebrow--clay">
                            {isLogin ? 'Welcome back' : 'New account'}
                        </p>

                        <h1 className="display display--l" style={{ marginTop: 'var(--s6)', maxWidth: '12ch' }}>
                            {isLogin ? <>Good to see <em>you.</em></> : <>Begin <em>here.</em></>}
                        </h1>

                        <p className="lead" style={{ marginTop: 'var(--s6)', maxWidth: '38ch' }}>
                            {isLogin
                                ? 'Patients land on a simple home screen. Caretakers land on the dashboard.'
                                : 'Patients can sign up freely. Caretakers need their patient\'s SmritiSetu ID to link accounts.'}
                        </p>

                        {!isLogin && (
                            <p className="notice" style={{ marginTop: 'var(--s6)', maxWidth: '40ch' }}>
                                Everyone gets a short SmritiSetu ID like <strong>ARKA-P-XXXXXX</strong>.
                                Caretakers use it to find the right person when names repeat.
                            </p>
                        )}
                    </div>

                    {/* Form column */}
                    <div className="panel panel--pad" style={{ maxWidth: '470px', width: '100%' }}>
                        {error && (
                            <div className="notice notice--error" style={{ marginBottom: 'var(--s5)' }} role="alert">
                                {error}
                            </div>
                        )}

                        {notice && (
                            <div className="notice notice--ok" style={{ marginBottom: 'var(--s5)' }} role="status">
                                {notice}
                            </div>
                        )}

                        <form onSubmit={handleSubmit} className="stack" style={{ '--gap': 'var(--s5)' }}>
                            {!isLogin && (
                                <div className="field">
                                    <label className="label" htmlFor="fullName">Full name</label>
                                    <div className="input-affix">
                                        <User size={16} aria-hidden="true" />
                                        <input
                                            id="fullName"
                                            type="text"
                                            name="fullName"
                                            value={formData.fullName}
                                            onChange={handleChange}
                                            className="input"
                                            placeholder="Your name"
                                            autoComplete="name"
                                            required
                                        />
                                    </div>
                                </div>
                            )}

                            <div className="field">
                                <label className="label" htmlFor="email">Email</label>
                                <div className="input-affix">
                                    <Mail size={16} aria-hidden="true" />
                                    <input
                                        id="email"
                                        type="email"
                                        name="email"
                                        value={formData.email}
                                        onChange={handleChange}
                                        className="input"
                                        placeholder="you@example.com"
                                        autoComplete="email"
                                        required
                                    />
                                </div>
                            </div>

                            <PasswordField
                                id="password"
                                value={formData.password}
                                onChange={handleChange}
                                placeholder={isLogin ? 'Your password' : 'At least 6 characters'}
                                autoComplete={isLogin ? 'current-password' : 'new-password'}
                                minLength={6}
                            />

                            {!isLogin && (
                                <div className="field">
                                    <span className="label" id="role-label">Account type</span>
                                    <div className="segmented" role="group" aria-labelledby="role-label">
                                        <button
                                            type="button"
                                            className="segmented__item"
                                            aria-pressed={formData.role === 'patient'}
                                            onClick={() => setRole('patient')}
                                        >
                                            <User size={16} aria-hidden="true" />
                                            Patient
                                        </button>
                                        <button
                                            type="button"
                                            className="segmented__item"
                                            aria-pressed={formData.role === 'caretaker'}
                                            onClick={() => setRole('caretaker')}
                                        >
                                            <UserCheck size={16} aria-hidden="true" />
                                            Caretaker
                                        </button>
                                    </div>
                                </div>
                            )}
                            {/* Phone number — required for caretakers (shown in
                                patient's "Call someone"), optional for patients. */}
                            {!isLogin && (
                                <div className="field reveal">
                                    <label className="label" htmlFor="phone">
                                        Your phone number{' '}
                                        {formData.role === 'caretaker' && <span className="label__req">*</span>}
                                    </label>
                                    <div className="input-affix">
                                        <Phone size={16} aria-hidden="true" />
                                        <input
                                            id="phone"
                                            type="tel"
                                            name="phone"
                                            value={formData.phone}
                                            onChange={handleChange}
                                            className="input"
                                            placeholder="+91 98765 43210"
                                            autoComplete="tel"
                                            maxLength={20}
                                            required={formData.role === 'caretaker'}
                                            aria-invalid={fieldErrors.phone ? 'true' : undefined}
                                            aria-describedby={fieldErrors.phone ? 'err-phone' : undefined}
                                        />
                                    </div>
                                    {fieldErrors.phone ? (
                                        <p id="err-phone" className="notice notice--error"
                                           style={{ fontSize: 'var(--text-xs)' }} role="alert">
                                            {fieldErrors.phone}
                                        </p>
                                    ) : (
                                        <p className="muted" style={{ fontSize: 'var(--text-xs)' }}>
                                            {formData.role === 'caretaker'
                                                ? 'Shown on the patient\u2019s \u201cCall someone\u201d screen so they can reach you.'
                                                : 'So a caretaker can reach you. Optional, but recommended.'}
                                        </p>
                                    )}
                                </div>
                            )}

                            {/* Patient contact details. Collected at signup because
                                an SOS from someone with no caretaker yet is
                                otherwise a dead end — the emergency contact is
                                what the app can still offer them. */}
                            {isPatientSignup && (
                                <>
                                    <div className="field reveal">
                                        <label className="label" htmlFor="emergencyContactName">
                                            Emergency contact name <span className="label__req">*</span>
                                        </label>
                                        <div className="input-affix">
                                            <User size={16} aria-hidden="true" />
                                            <input
                                                id="emergencyContactName"
                                                type="text"
                                                name="emergencyContactName"
                                                value={formData.emergencyContactName}
                                                onChange={handleChange}
                                                className="input"
                                                placeholder="A relative or friend"
                                                autoComplete="name"
                                                maxLength={100}
                                                required
                                                aria-invalid={fieldErrors.emergencyContactName ? 'true' : undefined}
                                                aria-describedby={fieldErrors.emergencyContactName ? 'err-ecName' : undefined}
                                            />
                                        </div>
                                        {fieldErrors.emergencyContactName && (
                                            <p id="err-ecName" className="notice notice--error"
                                               style={{ fontSize: 'var(--text-xs)' }} role="alert">
                                                {fieldErrors.emergencyContactName}
                                            </p>
                                        )}
                                    </div>

                                    <div className="field reveal">
                                        <label className="label" htmlFor="emergencyContactPhone">
                                            Emergency contact number <span className="label__req">*</span>
                                        </label>
                                        <div className="input-affix">
                                            <LifeBuoy size={16} aria-hidden="true" />
                                            <input
                                                id="emergencyContactPhone"
                                                type="tel"
                                                name="emergencyContactPhone"
                                                value={formData.emergencyContactPhone}
                                                onChange={handleChange}
                                                className="input"
                                                placeholder="+44 7700 900123"
                                                maxLength={20}
                                                required
                                                aria-invalid={fieldErrors.emergencyContactPhone ? 'true' : undefined}
                                                aria-describedby={fieldErrors.emergencyContactPhone ? 'err-ecPhone' : undefined}
                                            />
                                        </div>
                                        {fieldErrors.emergencyContactPhone ? (
                                            <p id="err-ecPhone" className="notice notice--error"
                                               style={{ fontSize: 'var(--text-xs)' }} role="alert">
                                                {fieldErrors.emergencyContactPhone}
                                            </p>
                                        ) : (
                                            <p className="muted" style={{ fontSize: 'var(--text-xs)' }}>
                                                Offered on the help screen if no caretaker is assigned yet.
                                            </p>
                                        )}
                                    </div>
                                </>
                            )}

                            {/* Both roles. A caretaker's photo is what gets
                                enrolled into their patients' albums when they
                                declare a relation, so it is not optional
                                either. */}
                            {!isLogin && (
                                <PhotoPicker
                                    value={avatar}
                                    onChange={(next) => {
                                        setAvatar(next)
                                        setFieldErrors(prev => ({ ...prev, avatar: '' }))
                                    }}
                                    onError={(message) =>
                                        setFieldErrors(prev => ({ ...prev, avatar: message }))
                                    }
                                    disabled={loading}
                                />
                            )}

                            {fieldErrors.avatar && (
                                <p className="notice notice--error" style={{ fontSize: 'var(--text-xs)' }} role="alert">
                                    {fieldErrors.avatar}
                                </p>
                            )}

                            {!isLogin && formData.role === 'caretaker' && (
                                <>
                                    <div className="field reveal">
                                        <label className="label" htmlFor="caretakerCode">
                                            Patient ID <span className="label__req">*</span>
                                        </label>
                                        <div className="input-affix">
                                            <KeyRound size={16} aria-hidden="true" />
                                            <input
                                                id="caretakerCode"
                                                type="text"
                                                name="caretakerCode"
                                                value={formData.caretakerCode}
                                                onChange={handleChange}
                                                className="input"
                                                placeholder="Format: ARKA-P-XXXXXX (from patient's profile)"
                                                required
                                            />
                                        </div>
                                        <p className="muted" style={{ fontSize: 'var(--text-xs)' }}>
                                            Ask your patient for their SmritiSetu ID — it's shown in their Profile section.
                                        </p>
                                    </div>

                                    {formData.caretakerCode.trim() && (
                                        <div className="field reveal">
                                            <label className="label" htmlFor="careRelationship">
                                                Your relationship to the patient <span className="label__req">*</span>
                                            </label>
                                            <div className="input-affix">
                                                <HeartHandshake size={16} aria-hidden="true" />
                                                <select
                                                    id="careRelationship"
                                                    name="careRelationship"
                                                    value={formData.careRelationship === 'Other' || RELATIONSHIP_SUGGESTIONS.includes(formData.careRelationship) ? formData.careRelationship : (formData.careRelationship ? 'Other' : '')}
                                                    onChange={(e) => {
                                                        const val = e.target.value;
                                                        if (val !== 'Other') {
                                                            handleChange(e);
                                                        } else {
                                                            handleChange({ target: { name: 'careRelationship', value: '' } });
                                                        }
                                                        setFieldErrors(prev => ({ ...prev, _showOtherRel: val === 'Other' }));
                                                    }}
                                                    className="input"
                                                    required
                                                >
                                                    <option value="" disabled>Select relationship...</option>
                                                    {RELATIONSHIP_SUGGESTIONS.map(s => (
                                                        <option key={s} value={s}>{s}</option>
                                                    ))}
                                                    <option value="Other">Other</option>
                                                </select>
                                            </div>
                                            
                                            {fieldErrors._showOtherRel && (
                                                <div className="input-affix" style={{ marginTop: 'var(--s2)' }}>
                                                    <HeartHandshake size={16} style={{ visibility: 'hidden' }} aria-hidden="true" />
                                                    <input
                                                        type="text"
                                                        name="careRelationship"
                                                        value={formData.careRelationship}
                                                        onChange={handleChange}
                                                        className="input"
                                                        placeholder="Please specify"
                                                        required
                                                        maxLength={80}
                                                    />
                                                </div>
                                            )}
                                            
                                            <p className="muted" style={{ fontSize: 'var(--text-xs)', marginTop: 'var(--s2)' }}>
                                                Shown to the patient as "your daughter", "your nurse", etc.
                                            </p>
                                        </div>
                                    )}
                                </>
                            )}

                            <button
                                type="submit"
                                className="btn btn--primary btn--lg btn--block"
                                disabled={loading}
                                style={{ marginTop: 'var(--s2)' }}
                            >
                                {loading ? (
                                    <>
                                        <span className="spinner spinner--onDark" />
                                        Working
                                    </>
                                ) : (
                                    <>
                                        {isLogin ? 'Sign in' : 'Create account'}
                                        <ArrowRight size={16} aria-hidden="true" />
                                    </>
                                )}
                            </button>
                        </form>

                        {/* Only offered while signing in. During signup there is
                            no password to have forgotten yet, and the link would
                            just be one more thing to read. */}
                        {isLogin && (
                            <p style={{ marginTop: 'var(--s4)', fontSize: 'var(--text-sm)' }}>
                                <Link to="/forgot-password" className="link">
                                    Forgotten your password?
                                </Link>
                            </p>
                        )}

                        <hr className="rule" style={{ margin: 'var(--s6) 0' }} />

                        <p className="row" style={{ fontSize: 'var(--text-sm)', gap: 'var(--s2)' }}>
                            <span className="muted">
                                {isLogin ? 'No account yet?' : 'Already registered?'}
                            </span>
                            <button
                                type="button"
                                className="link"
                                onClick={() => {
                                    setIsLogin(!isLogin)
                                    setError('')
                                    setNotice('')
                                }}
                            >
                                {isLogin ? 'Create one' : 'Sign in'}
                            </button>
                        </p>
                    </div>
                </div>
            </div>
        </main>
    )
}

export default Login
