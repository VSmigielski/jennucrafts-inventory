import { useEffect, useState } from 'react'
import type { Session } from '@supabase/supabase-js'
import { isDemo, supabase, supabaseConfigured } from './lib/supabase'
import { SignIn } from './components/SignIn'
import { Inventory } from './components/Inventory'

type Access = 'checking' | 'allowed' | 'denied'

export default function App() {
  const [session, setSession] = useState<Session | null | undefined>(undefined)
  const [access, setAccess] = useState<Access>('checking')

  useEffect(() => {
    if (!supabaseConfigured) return
    void supabase.auth.getSession().then(({ data }) => setSession(data.session))
    const { data } = supabase.auth.onAuthStateChange((_event, s) => setSession(s))
    return () => data.subscription.unsubscribe()
  }, [])

  // A signed-in account still needs to be on the owner list in the database.
  const userId = session?.user.id
  useEffect(() => {
    if (!userId) return
    setAccess('checking')
    void supabase.rpc('current_user_has_access').then(({ data, error }) => {
      setAccess(!error && data === true ? 'allowed' : 'denied')
    })
  }, [userId])

  const signOut = () => {
    setAccess('checking')
    void supabase.auth.signOut()
  }

  // Public demo: no sign-in, sample data in the browser.
  if (isDemo) return <Inventory email="Demo" onSignOut={() => undefined} />

  if (!supabaseConfigured) {
    return (
      <div className="signin-page">
        <div className="banner error" role="alert">
          Supabase isn’t configured. Copy <code>.env.example</code> to <code>.env.local</code>, add your project
          URL and publishable key, then restart <code>npm run dev</code>.
        </div>
      </div>
    )
  }

  if (session === undefined) return <div className="signin-page muted">Loading…</div>
  if (session === null) return <SignIn />

  const email = session.user.email ?? 'Signed in'

  if (access === 'checking') return <div className="signin-page muted">Checking access…</div>
  if (access === 'denied') {
    return (
      <div className="signin-page">
        <div className="panel signin">
          <img src="/logo.svg" alt="JennuCrafts" className="logo" />
          <h1>No access</h1>
          <p>
            <strong>{email}</strong> is signed in but doesn’t have access to this inventory.
          </p>
          <button type="button" onClick={signOut}>
            Sign out
          </button>
        </div>
      </div>
    )
  }

  return <Inventory email={email} onSignOut={signOut} />
}
