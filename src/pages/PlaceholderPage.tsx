interface PlaceholderPageProps {
  title: string
  description: string
}

function PlaceholderPage({ title, description }: PlaceholderPageProps) {
  return (
    <div className="space-y-4 px-4 pb-6 pt-5">
      <section>
        <h2 className="text-xl font-semibold">{title}</h2>
        <p className="mt-1 text-sm text-[#667085]">{description}</p>
      </section>
      <div className="rounded-[18px] border border-[#e6e9e8] bg-white p-5 text-sm text-[#667085] shadow-[0_2px_8px_rgba(16,24,40,0.07)]">
        This section is coming soon.
      </div>
    </div>
  )
}

export default PlaceholderPage
