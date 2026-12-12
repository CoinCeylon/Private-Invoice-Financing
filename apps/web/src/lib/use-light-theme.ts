import { useLayoutEffect } from 'react'

/**
 * The sign-in, status and management screens are only designed in the light theme. The workspace can switch the page
 * to the dark theme, and that setting stays on the document after sign-out, which made these screens mis-coloured.
 * This pins the light theme while one of them is shown, then hands the previous theme back (the workspace sets its
 * own again when it mounts). The saved preference in localStorage is not touched.
 */
export function useLightTheme() {
  useLayoutEffect(() => {
    const root = document.documentElement
    const previous = root.dataset.theme
    root.dataset.theme = 'light'
    return () => {
      if (previous) root.dataset.theme = previous
      else delete root.dataset.theme
    }
  }, [])
}
