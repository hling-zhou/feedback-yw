/**
 * @param {{
 *   title?: import('react').ReactNode,
 *   desc?: import('react').ReactNode,
 *   hint?: import('react').ReactNode,
 *   action?: import('react').ReactNode,
 * }} props
 */
export function PageHeader({ title, desc, hint, action }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0 flex-1">
        {title ? <h1 className="text-xl font-bold tracking-tight text-ink-900">{title}</h1> : null}
        {desc ? (
          <p className={`${title ? 'mt-0.5 ' : ''}text-sm leading-snug text-ink-500`}>{desc}</p>
        ) : null}
        {hint ? <p className="mt-1.5 whitespace-pre-line text-xs leading-relaxed text-ink-400">{hint}</p> : null}
      </div>
      {action}
    </div>
  )
}
