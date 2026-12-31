import { NextResponse } from 'next/server'

export const revalidate = 300 // Cache for 5 minutes

export async function GET() {
  try {
    const res = await fetch('https://www.mistyvisuals.com/api/website/home', {
      next: { revalidate: 300 },
    })

    if (!res.ok) {
      return NextResponse.json({ desktop: null, mobile: null }, { status: 200 })
    }

    const data = await res.json()
    const hero = data?.hero

    if (hero?.media_type === 'image' && hero.media_url) {
      return NextResponse.json(
        {
          desktop: hero.media_url,
          mobile: hero.mobile_url || hero.media_url,
        },
        {
          headers: {
            'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=600',
          },
        }
      )
    }

    return NextResponse.json({ desktop: null, mobile: null }, { status: 200 })
  } catch {
    return NextResponse.json({ desktop: null, mobile: null }, { status: 200 })
  }
}
