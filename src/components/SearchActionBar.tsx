import { Plus, Search } from 'lucide-react'

interface SearchActionBarProps {
  value: string
  onChange: (value: string) => void
  searchLabel: string
  placeholder: string
  actionLabel: string
  onActionClick: () => void
  actionDisabled?: boolean
}

/**
 * Shared floating search bar with unified primary pill CTA across Orders, Stocks, and Recipes.
 */
function SearchActionBar({
  value,
  onChange,
  searchLabel,
  placeholder,
  actionLabel,
  onActionClick,
  actionDisabled = false,
}: SearchActionBarProps) {
  return (
    <div className="relative z-10 -mt-6 px-5 md:mx-auto md:max-w-[1120px] md:px-8 lg:px-10">
      <div className="flex h-[48px] items-center gap-2.5 rounded-full border border-[#e7e2e2] bg-white pl-4 pr-1.5 shadow-[0_4px_14px_rgba(54,36,36,0.08)] transition-shadow focus-within:border-[#cf454b]/50 focus-within:ring-2 focus-within:ring-[#cf454b]/15 md:h-[52px] md:pl-5 md:pr-2">
        <Search size={16} aria-hidden="true" className="shrink-0 text-[#8b7b79]" />
        <input
          type="search"
          aria-label={searchLabel}
          placeholder={placeholder}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          className="min-w-0 flex-1 bg-transparent text-xs text-[#24352f] outline-none placeholder:text-[#8b7b79] [&::-webkit-search-cancel-button]:hidden md:text-sm"
        />
        {value && (
          <button
            type="button"
            onClick={() => onChange('')}
            aria-label="Clear search"
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs text-[#8b7b79] hover:bg-[#f2efef] hover:text-[#24352f]"
          >
            ✕
          </button>
        )}
        <button
          type="button"
          onClick={onActionClick}
          disabled={actionDisabled}
          className="inline-flex h-[36px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-[#cf454b] px-3.5 text-xs font-semibold text-white shadow-[0_2px_6px_rgba(207,69,75,0.24)] transition-colors hover:bg-[#b9363e] active:bg-[#a92f35] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#cf454b] disabled:cursor-not-allowed disabled:opacity-50 md:h-[38px] md:px-4 md:text-[13px]"
        >
          <Plus size={14} strokeWidth={2.5} aria-hidden="true" />
          <span>{actionLabel}</span>
        </button>
      </div>
    </div>
  )
}

export default SearchActionBar
