/**
 * TutorialPlay — 教程可运行示例：直接加载完整参考实现，支持实时编辑与重置。
 * 源码从 preview 虚拟模块取（build 时扫描 _files 生成），
 * mdx 里只写 <TutorialPlay id="01-start" />。
 */
import { useMemo, useState } from 'react'
import { Playground } from '../bridge/playground/Playground'
import { SiteThemeProvider } from '../bridge/theme'

// 虚拟模块：id → { starter, solution }。见 src/mdx/shikiform-vite.mjs。
import tutorialFiles from 'virtual:shikiform-tutorials'

export default function TutorialPlay({ id, english }: { id: string; english?: boolean }) {
  const [round, setRound] = useState(0)
  const files = useMemo(
    () => ({ 'App.tsx': tutorialFiles[id].solution || tutorialFiles[id].starter }),
    [id],
  )
  return (
    <SiteThemeProvider>
      <div className="tutorial-play">
        <Playground
          key={`${id}-${round}`}
          files={files}
          editing
          english={english}
          label={english ? 'Tutorial example' : '教程示例'}
          onReset={() => setRound((value) => value + 1)}
        />
      </div>
    </SiteThemeProvider>
  )
}
