'use client'

import { useRef, useState } from 'react'

export type ConfirmationError = 'stale' | 'failed'

/** Shared lock and receipt gate for in-chat confirmations. */
export function useActionConfirmation() {
  const lock = useRef(false)
  const [receipt, setReceipt] = useState<string>()
  const [error, setError] = useState<ConfirmationError>()
  const [busy, setBusy] = useState(false)

  function clear() {
    setReceipt(undefined)
    setError(undefined)
  }

  function perform(action: () => string | undefined, validate?: () => boolean) {
    if (lock.current) return false
    if (validate && !validate()) {
      setReceipt(undefined)
      setError('stale')
      return false
    }
    lock.current = true
    setBusy(true)
    try {
      const result = action()
      if (!result) {
        setReceipt(undefined)
        setError('failed')
        return false
      }
      setError(undefined)
      setReceipt(result)
      return true
    } catch {
      setReceipt(undefined)
      setError('failed')
      return false
    } finally {
      lock.current = false
      setBusy(false)
    }
  }

  return { receipt, error, busy, perform, clear }
}
