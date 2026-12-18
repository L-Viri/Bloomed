import { useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { ArrowRight, Flower2, Leaf, LockKeyhole, Mail } from 'lucide-react'
import { getSupabaseClient } from '../services/supabaseClient'

interface OwnerLoginPageProps {
  sessionError?: string | null
  isDemoMode?: boolean
  onDemoSignIn?: () => void
}

const devEmail = import.meta.env.DEV ? (import.meta.env.VITE_DEV_OWNER_EMAIL ?? '') : ''
const devPassword = import.meta.env.DEV ? (import.meta.env.VITE_DEV_OWNER_PASSWORD ?? '') : ''
const showDevFill = Boolean(import.meta.env.DEV && devEmail && devPassword)

function OwnerLoginPage({
  sessionError,
  isDemoMode = false,
  onDemoSignIn,
}: OwnerLoginPageProps) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [isSubmitting, setIsSubmitting] = useState(false)

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setErrorMessage(null)
    setIsSubmitting(true)

    if (isDemoMode && onDemoSignIn) {
      setIsSubmitting(false)
      onDemoSignIn()
      return
    }

    try {
      const { error } = await getSupabaseClient().auth.signInWithPassword({
        email,
        password,
      })
      if (error) {
        setErrorMessage(error.message)
        setIsSubmitting(false)
      }
    } catch (error: unknown) {
      setErrorMessage(
        error instanceof Error ? error.message : 'Unable to sign in. Please try again.',
      )
      setIsSubmitting(false)
    }
  }

  function fillTestAccount() {
    if (!showDevFill) return
    setEmail(devEmail)
    setPassword(devPassword)
    setErrorMessage(null)
  }

  return (
    <main className="relative flex min-h-dvh items-center justify-center overflow-hidden bg-[#FDF4F5] px-5 py-10 text-[#29242a]">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -left-28 -top-32 h-80 w-80 rounded-full bg-[#F2D2D5] opacity-80 blur-3xl"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -bottom-36 -right-24 h-96 w-96 rounded-full bg-[#F2D2D5] opacity-70 blur-3xl"
      />

      <section className="relative w-full max-w-[410px] rounded-[30px] border border-[#F2D2D5] bg-[#FFFFFF] p-6 shadow-[0_24px_70px_rgba(74,21,32,0.14)] backdrop-blur sm:p-9">
        <div className="mb-9 flex items-center gap-3">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#F2D2D5] text-[#A92F35]">
            <Flower2 aria-hidden="true" size={25} strokeWidth={1.8} />
          </div>
          <div>
            <p className="font-serif text-[20px] font-semibold leading-tight tracking-wide text-[#A92F35]">
              Bloomed
            </p>
            <p className="mt-1 text-[10px] font-semibold uppercase tracking-[0.2em] text-[#9e6d75]">
              KCLN Flower Shop
            </p>
          </div>
        </div>

        <div className="mb-7">
          <p className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.17em] text-[#9b4350]">
            <Leaf aria-hidden="true" size={13} />
            Owner / Manager
          </p>
          <h1 className="font-serif text-[32px] font-semibold leading-tight tracking-[-0.02em] text-[#33262a]">
            Welcome back
          </h1>
          <p className="mt-2 text-sm leading-6 text-[#6f6468]">
            Sign in to manage your shop and keep every bloom in order.
          </p>
        </div>

        <form className="space-y-4" onSubmit={handleSubmit}>
          <div>
            <label
              htmlFor="owner-email"
              className="mb-1.5 block text-xs font-semibold text-[#49363a]"
            >
              Email address
            </label>
            <div className="flex h-[50px] items-center gap-2.5 rounded-[14px] border border-[#F2D2D5] bg-white px-3.5 transition-colors focus-within:border-[#D35B61] focus-within:ring-2 focus-within:ring-[#D35B61]/25">
              <Mail aria-hidden="true" size={17} className="shrink-0 text-[#D35B61]" />
              <input
                id="owner-email"
                type="email"
                autoComplete="username"
                required
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder="you@yourshop.com"
                className="h-full min-w-0 flex-1 bg-transparent text-sm text-[#29242a] outline-none placeholder:text-[#a6979a]"
              />
            </div>
          </div>

          <div>
            <label
              htmlFor="owner-password"
              className="mb-1.5 block text-xs font-semibold text-[#49363a]"
            >
              Password
            </label>
            <div className="flex h-[50px] items-center gap-2.5 rounded-[14px] border border-[#F2D2D5] bg-white px-3.5 transition-colors focus-within:border-[#D35B61] focus-within:ring-2 focus-within:ring-[#D35B61]/25">
              <LockKeyhole aria-hidden="true" size={17} className="shrink-0 text-[#D35B61]" />
              <input
                id="owner-password"
                type="password"
                autoComplete="current-password"
                required
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                placeholder="Enter your password"
                className="h-full min-w-0 flex-1 bg-transparent text-sm text-[#29242a] outline-none placeholder:text-[#a6979a]"
              />
            </div>
          </div>

          {(errorMessage || sessionError) && (
            <p
              role="alert"
              className="rounded-xl border border-[#f1d4d0] bg-[#fff7f5] px-3.5 py-3 text-xs leading-5 text-[#a33c32]"
            >
              {errorMessage || sessionError}
            </p>
          )}

          <button
            type="submit"
            disabled={isSubmitting}
            className="flex h-[51px] w-full items-center justify-center gap-2 rounded-[15px] bg-[#A92F35] text-sm font-semibold text-white shadow-[0_7px_16px_rgba(169,47,53,0.2)] transition-colors hover:bg-[#8E2429] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#D35B61] disabled:cursor-wait disabled:opacity-65"
          >
            {isSubmitting ? 'Signing in…' : 'Sign in'}
            {!isSubmitting && <ArrowRight aria-hidden="true" size={17} />}
          </button>

          {isDemoMode && onDemoSignIn && (
            <p className="text-center text-xs text-[#6f6468]">
              Demo mode active — enter any email and password to sign back in.
            </p>
          )}
        </form>

        {showDevFill && (
          <>
            <div className="my-5 flex items-center gap-3">
              <span className="h-px flex-1 bg-[#eadfe0]" />
              <span className="text-[10px] font-medium uppercase tracking-[0.14em] text-[#a6979a]">
                or
              </span>
              <span className="h-px flex-1 bg-[#eadfe0]" />
            </div>

            <button
              type="button"
              onClick={fillTestAccount}
              className="h-10 w-full rounded-[13px] border border-[#F2D2D5] bg-[#FDF4F5] text-xs font-semibold text-[#A92F35] transition-colors hover:border-[#D35B61] hover:bg-[#F2D2D5] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#D35B61]"
            >
              Fill Test Account
            </button>
          </>
        )}

        <div className="mt-5 border-t border-[#f2e4e5] pt-4">
          <Link
            to="/order"
            className="flex h-11 w-full items-center justify-center gap-2 rounded-[14px] border border-[#F2D2D5] bg-[#FDF4F5] px-4 text-xs font-semibold text-[#A92F35] transition-colors hover:border-[#D35B61] hover:bg-[#F2D2D5] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#D35B61]"
          >
            <Flower2 aria-hidden="true" size={15} />
            <span>Go to Customer Order Form</span>
            <ArrowRight aria-hidden="true" size={14} />
          </Link>
        </div>

        <p className="mt-6 text-center text-[10px] leading-5 text-[#93858a]">
          A calm space to care for your flowers and your business.
        </p>
      </section>
    </main>
  )
}

export default OwnerLoginPage
