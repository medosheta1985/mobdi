import io

# preload
p = 'src/electron/preload.ts'
s = io.open(p, encoding='utf-8').read()
old = """  onAddUrl: (callback: (url: string) => void) => {"""
new = """  onAddUrl: (callback: (request: string | { url: string; filename?: string }) => void) => {"""
assert old in s
s = s.replace(old, new, 1)
io.open(p, 'w', encoding='utf-8', newline='').write(s)

# api types
p = 'src/renderer/api.ts'
s = io.open(p, encoding='utf-8').read()
old = """  onAddUrl?: (callback: (url: string) => void) => () => void;"""
new = """  onAddUrl?: (callback: (request: AddUrlRequest) => void) => () => void;"""
assert old in s
s = s.replace(old, new, 1)

old = """export interface MobdiBridge {"""
new = """/** A link pushed in from the browser, clipboard or the OS. */
export type AddUrlRequest = string | { url: string; filename?: string };

export interface MobdiBridge {"""
assert old in s
s = s.replace(old, new, 1)
io.open(p, 'w', encoding='utf-8', newline='').write(s)

# App handler
p = 'src/renderer/App.tsx'
s = io.open(p, encoding='utf-8').read()
old = """    const off = window.mobdi?.onAddUrl?.((url) => openFileInfoRef.current({ mode: 'new', url }));"""
new = """    const off = window.mobdi?.onAddUrl?.((request) => {
      const url = typeof request === 'string' ? request : request?.url;
      if (!url) return;
      // Every intercepted link is confirmed in \"معلومات ملف التحميل\".
      openFileInfoRef.current({ mode: 'new', url });
    });"""
assert old in s
s = s.replace(old, new, 1)
io.open(p, 'w', encoding='utf-8', newline='').write(s)
print('add-url payload wired')
