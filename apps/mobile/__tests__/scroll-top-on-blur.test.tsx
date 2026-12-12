import { act, render, renderHook } from '@testing-library/react-native'
import type { ReactNode } from 'react'
import { NavigationContext } from 'expo-router/react-navigation'
import { scrollToTop, useScrollTopOnBlur, type ScrollTarget } from '../src/ui/parent/useScrollTopOnBlur'

/** A stand-in for a screen's navigation object: listeners by event, and whether the screen is focused. */
function fakeNavigation(focused = true) {
  const listeners = new Map<string, Set<() => void>>()
  const nav = {
    focused,
    isFocused: () => nav.focused,
    addListener: jest.fn((type: string, cb: () => void) => {
      const set = listeners.get(type) ?? new Set()
      set.add(cb)
      listeners.set(type, set)
      return () => set.delete(cb)
    }),
    emit: (type: string) => listeners.get(type)?.forEach((cb) => cb()),
    count: () => [...listeners.values()].reduce((n, s) => n + s.size, 0),
  }
  return nav
}

function withNavigation(nav: ReturnType<typeof fakeNavigation>) {
  return ({ children }: { children: ReactNode }) => (
    // The hook only uses addListener and isFocused.
    <NavigationContext.Provider value={nav as never}>{children}</NavigationContext.Provider>
  )
}

describe('scrollToTop', () => {
  it('uses scrollToOffset on a FlatList, scrollTo on a ScrollView, the scroll responder of a SectionList', () => {
    const list = { scrollToOffset: jest.fn() }
    scrollToTop(list, false)
    expect(list.scrollToOffset).toHaveBeenCalledWith({ offset: 0, animated: false })

    const view = { scrollTo: jest.fn() }
    scrollToTop(view, true)
    expect(view.scrollTo).toHaveBeenCalledWith({ x: 0, y: 0, animated: true })

    const responder = { scrollTo: jest.fn() }
    const sections: ScrollTarget = { getScrollResponder: () => responder }
    scrollToTop(sections, false)
    expect(responder.scrollTo).toHaveBeenCalledWith({ x: 0, y: 0, animated: false })

    expect(() => scrollToTop(null, false)).not.toThrow()
  })
})

describe('useScrollTopOnBlur', () => {
  it('puts the scroller back at the top, without animation, when the screen loses focus', async () => {
    const nav = fakeNavigation()
    const { result } = await renderHook(() => useScrollTopOnBlur<ScrollTarget>(), { wrapper: withNavigation(nav) })
    const scroller = { scrollTo: jest.fn() }
    result.current.current = scroller
    await act(() => nav.emit('blur'))
    expect(scroller.scrollTo).toHaveBeenCalledWith({ x: 0, y: 0, animated: false })
  })

  it("tapping the shown screen's own tab scrolls it up, animated; a tab press while not shown does nothing", async () => {
    const nav = fakeNavigation(true)
    const { result } = await renderHook(() => useScrollTopOnBlur<ScrollTarget>(), { wrapper: withNavigation(nav) })
    const list = { scrollToOffset: jest.fn() }
    result.current.current = list
    await act(() => nav.emit('tabPress'))
    expect(list.scrollToOffset).toHaveBeenCalledWith({ offset: 0, animated: true })

    list.scrollToOffset.mockClear()
    nav.focused = false
    await act(() => nav.emit('tabPress'))
    expect(list.scrollToOffset).not.toHaveBeenCalled()
  })

  it('removes its listeners on unmount', async () => {
    const nav = fakeNavigation()
    const { unmount } = await renderHook(() => useScrollTopOnBlur<ScrollTarget>(), { wrapper: withNavigation(nav) })
    expect(nav.count()).toBe(2)
    await unmount()
    expect(nav.count()).toBe(0)
  })

  it('does nothing outside a navigator (a component rendered on its own)', async () => {
    function Alone() {
      const ref = useScrollTopOnBlur<ScrollTarget>()
      ref.current = { scrollTo: jest.fn() }
      return null
    }
    await expect(render(<Alone />)).resolves.toBeDefined()
  })
})
