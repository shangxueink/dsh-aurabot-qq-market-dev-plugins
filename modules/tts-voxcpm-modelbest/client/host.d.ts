import type { ComponentType, ReactNode } from 'react'

declare global {
  const call: <T>(path: string, body?: object) => Promise<T & { ok?: boolean; message?: string }>
  const ui: {
    Card: ComponentType<{ className?: string; title: string; desc?: string; extra?: ReactNode; children?: ReactNode }>
    Btn: ComponentType<{ kind?: 'primary'; disabled?: boolean; onClick(): void; children: ReactNode }>
    Empty: ComponentType<{ icon: string; text: string }>
    Row: ComponentType<{ label: ReactNode; hint?: ReactNode; children: ReactNode }>
  }
}
