/*
 * Adapted from Rare UI (https://rareui.com), components/ui/model-picker.tsx.
 * Copyright (c) 2026 Swami Malode. MIT + Commons Clause; attribution required.
 * Modified for Parallax App: Tailwind classes replaced with plain CSS (see rareui.css).
 */
import { Check, ChevronsUpDown, Search } from 'lucide-react'
import {
  AnimatePresence,
  animate,
  motion,
  useReducedMotion,
  type AnimationPlaybackControls,
  type Transition,
  type Variants,
} from 'motion/react'
import React, { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { cn } from './cn'

export type PickerModel = {
  id: string
  name: string
  provider?: string
  icon?: React.ReactNode
  description?: string
  speed?: number
  intelligence?: number
}

type Phase = 'closed' | 'open' | 'closing'
type Point = { x: number; y: number }

const PANEL_WIDTH = 288
const PANEL_RADIUS = 16
const LIST_MAX_HEIGHT = 320
const EDGE = 8
const METER_STEPS = 5
const ROLL_STAGGER = 0.014

const OPEN: Transition = { type: 'spring', duration: 0.42, bounce: 0.14 }
const CLOSE: Transition = { type: 'spring', duration: 0.36, bounce: 0.06 }
const SLIDE: Transition = { type: 'spring', duration: 0.3, bounce: 0.12 }
// fast and bounceless so the highlight stays under the pointer instead of trailing it
const TRACK: Transition = { type: 'spring', duration: 0.18, bounce: 0 }
const ROLL: Transition = { type: 'spring', duration: 0.42, bounce: 0.1 }
const INSTANT: Transition = { duration: 0 }

const swapVariants: Variants = {
  enter: { opacity: 0, scale: 0.5, filter: 'blur(4px)' },
  center: { opacity: 1, scale: 1, filter: 'blur(0px)' },
  exit: { opacity: 0, scale: 0.5, filter: 'blur(4px)' },
}

function RollingText({ text, roll }: { text: string; roll: boolean }) {
  // letters keep their identity by occurrence, so the ones two names share slide into place instead of rolling
  const seen: Record<string, number> = {}
  const letters = [...text].map((char) => {
    seen[char] = (seen[char] ?? 0) + 1
    return { char, key: `${char}${seen[char]}` }
  })

  return (
    <span aria-hidden className="rp-rolling">
      <AnimatePresence mode="popLayout" initial={false}>
        {letters.map(({ char, key }, i) => (
          <motion.span
            key={key}
            layout={roll ? 'position' : false}
            initial={{ opacity: 0, y: '0.7em', filter: 'blur(3px)' }}
            animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
            exit={{ opacity: 0, y: '-0.7em', filter: 'blur(3px)', transition: roll ? { duration: 0.12 } : INSTANT }}
            transition={roll ? { ...ROLL, delay: i * ROLL_STAGGER } : INSTANT}
          >
            {char}
          </motion.span>
        ))}
      </AnimatePresence>
    </span>
  )
}

function Meter({ label, value }: { label: string; value: number }) {
  return (
    <span className="rp-meter">
      <span>{label}</span>
      <span className="rp-meter-bars" role="img" aria-label={`${value} of ${METER_STEPS}`}>
        {Array.from({ length: METER_STEPS }, (_, i) => (
          <i key={i} data-on={i < value} style={{ transitionDelay: `${i * 30}ms` }} />
        ))}
      </span>
    </span>
  )
}

export type ModelPickerProps = Omit<React.ComponentProps<'div'>, 'onChange' | 'defaultValue' | 'children'> & {
  models: PickerModel[]
  value?: string
  defaultValue?: string
  onChange?: (id: string) => void
  searchable?: boolean
  disabled?: boolean
}

function ModelPicker({
  models,
  value,
  defaultValue,
  onChange,
  searchable = true,
  disabled = false,
  className,
  ...props
}: ModelPickerProps) {
  const reduced = !!useReducedMotion()
  const id = useId()
  const listId = `${id}-list`
  const [inner, setInner] = useState(defaultValue ?? models[0]?.id)
  const selectedId = value ?? inner
  const selected = models.find((model) => model.id === selectedId) ?? models[0]

  const [phase, setPhase] = useState<Phase>('closed')
  const [foldTo, setFoldTo] = useState<string | undefined>(undefined)
  const [picked, setPicked] = useState<string | undefined>(undefined)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)

  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const triggerIconRef = useRef<HTMLSpanElement>(null)
  const surfaceRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const highlightRef = useRef<HTMLDivElement>(null)
  const highlightPlacedRef = useRef(false)
  const placeRef = useRef<Point>({ x: 0, y: 0 })
  const heightRef = useRef(0)
  const runningRef = useRef<AnimationPlaybackControls[]>([])

  const open = phase === 'open'
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return q ? models.filter((model) => `${model.name} ${model.provider ?? ''}`.toLowerCase().includes(q)) : models
  }, [models, query])
  const detailed = models.some((model) => model.description || model.speed || model.intelligence)
  const current = filtered[active]

  const show = () => {
    if (disabled || phase !== 'closed') {
      return
    }
    setQuery('')
    setActive(Math.max(0, models.indexOf(selected)))
    setPhase('open')
  }

  // a mouse pick hands focus back without the keyboard ring, a keyboard one keeps it
  const close = (to: string | undefined, refocus: 'keyboard' | 'pointer' | false) => {
    if (phase !== 'open') {
      return
    }
    setFoldTo(to)
    setPhase(reduced ? 'closed' : 'closing')
    if (refocus) {
      triggerRef.current?.focus({ preventScroll: true, focusVisible: refocus === 'keyboard' } as FocusOptions)
    }
  }

  const choose = (model: PickerModel, via: 'keyboard' | 'pointer') => {
    if (value === undefined) {
      setInner(model.id)
    }
    if (model.id !== selectedId) {
      onChange?.(model.id)
    }
    setPicked(model.id)
    close(model.id, via)
  }

  // the panel is laid out in place from the first frame; a pill-shaped window opens around the chosen row and later folds back onto it
  useLayoutEffect(() => {
    const root = rootRef.current
    const trigger = triggerRef.current
    const pillIcon = triggerIconRef.current
    const surface = surfaceRef.current
    const content = contentRef.current
    const list = listRef.current
    if (phase === 'closed' || !root || !trigger || !pillIcon || !surface || !content || !list) {
      return
    }

    const pillWidth = trigger.offsetWidth
    const pillHeight = trigger.offsetHeight
    const height = content.offsetHeight
    const rootRect = root.getBoundingClientRect()
    // screen rects include any zoom or scale above the picker, while offsets and styles are in local pixels
    const scale = rootRect.width / root.offsetWidth || 1

    // the content offset that sits a row's icon and center exactly on the pill's
    const alignTo = (row: Element | null | undefined): Point | null => {
      const icon = row?.querySelector('[data-slot="model-picker-icon"]')
      if (!row || !icon) {
        return null
      }
      const box = content.getBoundingClientRect()
      const rowRect = row.getBoundingClientRect()
      return {
        x: (pillIcon.getBoundingClientRect().left - rootRect.left - (icon.getBoundingClientRect().left - box.left)) / scale,
        y: pillHeight / 2 - (rowRect.top + rowRect.height / 2 - box.top) / scale,
      }
    }
    const pillWindow = (at: Point) => {
      const top = -at.y
      const left = -at.x
      const right = PANEL_WIDTH - left - pillWidth
      const bottom = height - top - pillHeight
      return `inset(${top}px ${right}px ${bottom}px ${left}px round ${pillHeight / 2}px)`
    }
    const fullWindow = `inset(0px 0px 0px 0px round ${PANEL_RADIUS}px)`

    runningRef.current.forEach((control) => control.stop())
    runningRef.current = []

    if (phase === 'open') {
      const row = list.querySelector<HTMLElement>('[aria-selected="true"]')
      if (row && list.scrollHeight > list.clientHeight) {
        list.scrollTop = row.offsetTop - list.clientHeight / 2 + row.offsetHeight / 2
      }
      const aligned = alignTo(row) ?? { x: 0, y: 0 }
      const place = {
        x: Math.max(
          (EDGE - rootRect.left) / scale,
          Math.min(aligned.x, (window.innerWidth - EDGE - rootRect.left) / scale - PANEL_WIDTH),
        ),
        y: Math.max(
          (EDGE - rootRect.top) / scale,
          Math.min(aligned.y, (window.innerHeight - EDGE - rootRect.top) / scale - height),
        ),
      }
      placeRef.current = place
      heightRef.current = height
      content.style.transform = `translateX(${place.x}px) translateY(${place.y}px)`
      ;(searchable ? inputRef.current : list)?.focus({ preventScroll: true })

      if (reduced) {
        content.style.clipPath = fullWindow
        Object.assign(surface.style, {
          left: `${place.x}px`,
          top: `${place.y}px`,
          width: `${PANEL_WIDTH}px`,
          height: `${height}px`,
          borderRadius: `${PANEL_RADIUS}px`,
          opacity: '1',
        })
        return
      }
      content.style.clipPath = pillWindow(place)
      runningRef.current = [
        animate(content, { clipPath: fullWindow }, OPEN),
        animate(
          surface,
          {
            left: [0, place.x],
            top: [0, place.y],
            width: [pillWidth, PANEL_WIDTH],
            height: [pillHeight, height],
            borderRadius: [pillHeight / 2, PANEL_RADIUS],
          },
          OPEN,
        ),
        animate(surface, { opacity: [0, 1] }, { duration: 0.12 }),
      ]
      return
    }

    // closing: the row being folded into rides back to the pill while everything around it clips away
    const from = placeRef.current
    const row = foldTo ? list.querySelector(`[data-id="${CSS.escape(foldTo)}"]`) : null
    const rowRect = row?.getBoundingClientRect()
    const listRect = list.getBoundingClientRect()
    // a row scrolled out of the list is hidden by its overflow, so folding onto it would end on an empty window
    const visible = rowRect && rowRect.top >= listRect.top - 1 && rowRect.bottom <= listRect.bottom + 1
    const aligned = visible ? alignTo(row) : null
    const to = aligned ?? from
    runningRef.current = [
      animate(content, { x: [from.x, to.x], y: [from.y, to.y], clipPath: pillWindow(to) }, CLOSE),
      animate(content, { opacity: aligned ? 1 : 0 }, { duration: 0.12 }),
      animate(
        surface,
        { left: 0, top: 0, width: pillWidth, height: pillHeight, borderRadius: pillHeight / 2 },
        CLOSE,
      ),
      animate(surface, { opacity: 0 }, { duration: 0.2, delay: 0.1 }),
    ]
    const finish = runningRef.current
    Promise.all(finish.map((control) => control.finished)).then(() => {
      if (runningRef.current === finish) {
        setPhase('closed')
      }
    })
  }, [phase, foldTo, reduced, searchable])

  useEffect(() => () => runningRef.current.forEach((control) => control.stop()), [])

  // filtering changes the panel height, so the surface follows it
  useEffect(() => {
    const content = contentRef.current
    const surface = surfaceRef.current
    if (!open || !content || !surface) {
      return
    }
    const observer = new ResizeObserver(() => {
      const height = content.offsetHeight
      if (height !== heightRef.current) {
        heightRef.current = height
        animate(surface, { height }, reduced ? INSTANT : SLIDE)
      }
    })
    observer.observe(content)
    return () => observer.disconnect()
  }, [open, reduced])

  useEffect(() => {
    if (!open) {
      return
    }
    const outside = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        close(selectedId, false)
      }
    }
    const resize = () => close(selectedId, false)
    document.addEventListener('pointerdown', outside)
    window.addEventListener('resize', resize)
    return () => {
      document.removeEventListener('pointerdown', outside)
      window.removeEventListener('resize', resize)
    }
  })

  // positioned from layout offsets, not screen rects, so zoom or scale above the picker cannot throw it off
  useLayoutEffect(() => {
    const highlight = highlightRef.current
    const row = listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)
    if (!highlight) {
      highlightPlacedRef.current = false
      return
    }
    if (!row || phase === 'closing') {
      animate(highlight, { opacity: 0 }, reduced ? INSTANT : { duration: 0.15 })
      return
    }
    const target = { y: row.offsetTop, height: row.offsetHeight, opacity: 1 }
    animate(highlight, target, highlightPlacedRef.current && !reduced ? TRACK : INSTANT)
    highlightPlacedRef.current = true
  }, [active, filtered, phase, reduced])

  useEffect(() => {
    const list = listRef.current
    const row = list?.querySelector<HTMLElement>(`[data-index="${active}"]`)
    if (!open || !list || !row) {
      return
    }
    if (row.offsetTop < list.scrollTop) {
      list.scrollTop = row.offsetTop - 6
    } else if (row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight) {
      list.scrollTop = row.offsetTop + row.offsetHeight - list.clientHeight + 6
    }
  }, [active, open])

  const onPanelKey = (event: React.KeyboardEvent) => {
    const count = filtered.length
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (count) {
        setActive((n) => (n + (event.key === 'ArrowDown' ? 1 : -1) + count) % count)
      }
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      setActive(event.key === 'Home' ? 0 : Math.max(0, count - 1))
    } else if (event.key === 'Enter') {
      event.preventDefault()
      if (current) {
        choose(current, 'keyboard')
      }
    } else if (event.key === 'Escape') {
      event.preventDefault()
      close(selectedId, 'keyboard')
    } else if (event.key === 'Tab') {
      close(selectedId, false)
    }
  }

  const onTriggerKey = (event: React.KeyboardEvent) => {
    if (disabled) {
      return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      show()
    }
  }

  let index = -1
  const groups: { provider?: string; items: { model: PickerModel; index: number }[] }[] = []
  for (const model of filtered) {
    index += 1
    const last = groups[groups.length - 1]
    if (last && last.provider === model.provider) {
      last.items.push({ model, index })
    } else {
      groups.push({ provider: model.provider, items: [{ model, index }] })
    }
  }

  if (!selected) {
    return null
  }

  // a pick already flies the row into place, so only outside changes to value roll the name
  const roll = !reduced && selected.id !== picked

  return (
    <div ref={rootRef} data-slot="model-picker" className={cn('rp-root', className)} {...props}>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-label={`Model: ${selected.name}`}
        onClick={() => (disabled ? undefined : open ? close(selectedId, 'pointer') : show())}
        onKeyDown={onTriggerKey}
        className="rp-trigger"
        data-hidden={phase !== 'closed' || undefined}
        data-disabled={disabled || undefined}
      >
        <span ref={triggerIconRef} className="rp-trigger-icon">
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.span
              key={selected.id}
              variants={swapVariants}
              initial="enter"
              animate="center"
              exit="exit"
              transition={roll ? ROLL : INSTANT}
              className="rp-swap"
            >
              {selected.icon}
            </motion.span>
          </AnimatePresence>
        </span>
        <RollingText text={selected.name} roll={roll} />
        <motion.span
          className="rp-chevrons"
          animate={{ opacity: phase === 'closed' ? 0.45 : 0 }}
          transition={reduced || phase !== 'closed' ? INSTANT : { duration: 0.25 }}
        >
          <ChevronsUpDown className="rp-chevrons-icon" />
        </motion.span>
      </button>

      {phase !== 'closed' && (
        <>
          <div
            ref={surfaceRef}
            aria-hidden
            className="rp-surface"
          />
          <div
            ref={contentRef}
            data-slot="model-picker-panel"
            onKeyDown={onPanelKey}
            className={cn('rp-content', phase === 'closing' && 'rp-content-closing')}
            style={{ width: PANEL_WIDTH }}
          >
            {searchable && (
              <div className="rp-search">
                <Search className="rp-search-icon" />
                <input
                  ref={inputRef}
                  value={query}
                  onChange={(event) => {
                    setQuery(event.target.value)
                    setActive(0)
                  }}
                  placeholder="Search models"
                  role="combobox"
                  aria-expanded={open}
                  aria-controls={listId}
                  aria-activedescendant={current ? `${id}-option-${active}` : undefined}
                  aria-label="Search models"
                />
              </div>
            )}

            <div
              ref={listRef}
              id={listId}
              role="listbox"
              tabIndex={searchable ? undefined : -1}
              aria-label="Models"
              aria-activedescendant={!searchable && current ? `${id}-option-${active}` : undefined}
              className="rp-list"
              style={{ maxHeight: LIST_MAX_HEIGHT }}
            >
              <div
                ref={highlightRef}
                aria-hidden
                className="rp-highlight"
              />
              {groups.map((group, g) => (
                <div key={`${group.provider ?? ''}-${g}`} role="group" aria-label={group.provider}>
                  {group.provider && (
                    <div className="rp-group-label">
                      {group.provider}
                    </div>
                  )}
                  {group.items.map(({ model, index: i }) => {
                    const isSelected = model.id === selected.id
                    return (
                      <div
                        key={model.id}
                        id={`${id}-option-${i}`}
                        role="option"
                        aria-selected={isSelected}
                        data-id={model.id}
                        data-index={i}
                        data-active={i === active || model.id === foldTo}
                        onPointerMove={() => setActive(i)}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => choose(model, 'pointer')}
                        className="rp-row"
                      >
                        <span
                          data-slot="model-picker-icon"
                          className="rp-row-icon"
                        >
                          {model.icon}
                        </span>
                        <span className="rp-row-name">{model.name}</span>
                        {isSelected && (
                          <Check
                            className="rp-row-check"
                            style={{ opacity: phase === 'closing' ? 0 : undefined }}
                          />
                        )}
                      </div>
                    )
                  })}
                </div>
              ))}
              {!filtered.length && (
                <div className="rp-empty">
                  No models match
                </div>
              )}
            </div>

            {detailed && current && (
              <div className="rp-footer">
                <span className="rp-footer-name">
                  <AnimatePresence mode="popLayout" initial={false}>
                    <motion.span
                      key={current.id}
                      initial={{ opacity: 0, y: 4, filter: 'blur(3px)' }}
                      animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
                      exit={{ opacity: 0, y: -4, filter: 'blur(3px)' }}
                      transition={reduced ? INSTANT : SLIDE}
                      className="rp-footer-swap"
                    >
                      {current.description ?? current.name}
                    </motion.span>
                  </AnimatePresence>
                </span>
                <span className="rp-footer-meta">
                  {current.speed !== undefined && <Meter label="Speed" value={current.speed} />}
                  {current.intelligence !== undefined && (
                    <Meter label="Intelligence" value={current.intelligence} />
                  )}
                </span>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  )
}

export { ModelPicker }
export default ModelPicker
