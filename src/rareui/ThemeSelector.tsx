/*
 * Adapted from Rare UI (https://rareui.com), components/ui/theme-selector.tsx.
 * Copyright (c) 2026 Swami Malode. MIT + Commons Clause; attribution required.
 * Modified for Parallax App: Tailwind classes replaced with plain CSS (see rareui.css),
 * previews recolored to the Parallax palette, and a "system" split preview added.
 */
import { useRef, useState, type ComponentProps, type KeyboardEvent } from 'react'

export type ThemePalette = {
  sidebar: string
  panel: string
  border: string
  strong: string
  muted: string
  tile: string
}

export type ThemeOption = {
  value: string
  label: string
  colors: ThemePalette
}

// approximations of the app's glass palette, for the mini window previews
export const PARALLAX_THEMES: ThemeOption[] = [
  {
    value: 'dark',
    label: 'Dark',
    colors: {
      sidebar: '#1b1c23',
      panel: '#12131a',
      border: 'rgba(255, 255, 255, 0.09)',
      strong: '#5b5f73',
      muted: '#2b2d3a',
      tile: '#20222d',
    },
  },
  {
    value: 'light',
    label: 'Light',
    colors: {
      sidebar: '#eef1f9',
      panel: '#ffffff',
      border: 'rgba(23, 41, 63, 0.08)',
      strong: '#d5d9e6',
      muted: '#e9ecf4',
      tile: '#f1f3f9',
    },
  },
  {
    value: 'system',
    label: 'System',
    colors: {
      sidebar: '#1b1c23',
      panel: '#ffffff',
      border: 'rgba(23, 41, 63, 0.12)',
      strong: '#c9cede',
      muted: '#e2e5ee',
      tile: '#eceef6',
    },
  },
]

const STEPS = new Map([
  ['ArrowRight', 1],
  ['ArrowDown', 1],
  ['ArrowLeft', -1],
  ['ArrowUp', -1],
])

export type ThemeSelectorProps = Omit<
  ComponentProps<'div'>,
  'defaultValue' | 'onChange'
> & {
  themes?: ThemeOption[]
  value?: string | null
  defaultValue?: string
  onChange?: (value: string) => void
  labels?: boolean
  disabled?: boolean
}

export function ThemeSelector({
  themes = PARALLAX_THEMES,
  value,
  defaultValue,
  onChange,
  labels = true,
  disabled,
  className,
  ...props
}: ThemeSelectorProps) {
  const [uncontrolled, setUncontrolled] = useState(defaultValue ?? themes[0]?.value)
  const items = useRef<(HTMLButtonElement | null)[]>([])

  // null keeps it controlled with nothing picked, like before the theme is known on the client
  const selected = value === undefined ? uncontrolled : value
  const selectedIndex = themes.findIndex((theme) => theme.value === selected)

  const select = (next: string) => {
    if (next === selected) return
    if (value === undefined) setUncontrolled(next)
    onChange?.(next)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const step = STEPS.get(event.key)
    let target: number
    if (event.key === 'Home') target = 0
    else if (event.key === 'End') target = themes.length - 1
    else if (step) target = (index + step + themes.length) % themes.length
    else return
    event.preventDefault()
    items.current[target]?.focus()
    select(themes[target].value)
  }

  return (
    <div
      role="radiogroup"
      aria-label="Theme"
      aria-disabled={disabled || undefined}
      data-slot="theme-selector"
      className={['ts-root', disabled ? 'ts-disabled' : '', className ?? ''].filter(Boolean).join(' ')}
      {...props}
    >
      {themes.map((theme, index) => {
        const active = theme.value === selected
        return (
          <div key={theme.value} data-slot="theme-selector-option" className="ts-option">
            <button
              ref={(el) => {
                items.current[index] = el
              }}
              type="button"
              role="radio"
              aria-checked={active}
              aria-label={theme.label}
              // with no match, the first item stays reachable by tab
              tabIndex={(selectedIndex === -1 ? index === 0 : active) ? 0 : -1}
              disabled={disabled}
              data-slot="theme-selector-item"
              data-state={active ? 'checked' : 'unchecked'}
              onClick={() => select(theme.value)}
              onKeyDown={(event) => onKeyDown(event, index)}
              className="ts-item"
            >
              <span className="ts-frame">
                <Preview colors={theme.colors} />
              </span>
              <span className="ts-ring ts-ring-hover" />
              <span className="ts-ring ts-ring-active" data-state={active ? 'checked' : 'unchecked'} />
              <span className="ts-focus-ring" />
            </button>
            {labels && (
              <span aria-hidden data-slot="theme-selector-label" className="ts-label" data-state={active ? 'checked' : 'unchecked'}>
                {theme.label}
              </span>
            )}
          </div>
        )
      })}
    </div>
  )
}

function Preview({ colors }: { colors: ThemePalette }) {
  const vars = {
    '--ts-sidebar': colors.sidebar,
    '--ts-panel': colors.panel,
    '--ts-border': colors.border,
    '--ts-strong': colors.strong,
    '--ts-muted': colors.muted,
    '--ts-tile': colors.tile,
  } as ComponentProps<'span'>['style']

  return (
    <span aria-hidden data-slot="theme-selector-preview" style={vars} className="ts-preview">
      <span className="ts-side">
        <span className="ts-dots">
          {[0, 1, 2].map((dot) => (
            <span key={dot} className="ts-dot" />
          ))}
        </span>
        <span className="ts-side-stack">
          <span className="ts-side-pill"><i className="ts-bar ts-bar-strong" style={{ width: '34%' }} /></span>
          <span className="ts-side-row"><i className="ts-bar" style={{ width: '46%' }} /></span>
          <span className="ts-side-row"><i className="ts-bar" style={{ width: '28%' }} /></span>
        </span>
        <span className="ts-side-footer">
          <span className="ts-avatar" />
          <i className="ts-bar" style={{ width: '24%' }} />
        </span>
      </span>
      <span className="ts-main">
        <span className="ts-main-stack">
          <i className="ts-bar ts-bar-strong" style={{ width: '38%' }} />
          <i className="ts-bar" style={{ width: '64%' }} />
        </span>
        <span className="ts-tiles">
          {[0, 1, 2].map((tile) => (
            <span key={tile} className="ts-tile" />
          ))}
        </span>
        <span className="ts-block" />
      </span>
    </span>
  )
}

export default ThemeSelector
