// src/components/Scene/AdaptiveRenderer.jsx
import { useEffect, useRef, useCallback } from 'react'
import { useThree } from '@react-three/fiber'

// Must be rendered inside <Canvas> to access useThree().
//
// Pilote la boucle de rendu Three.js selon `mode` :
//   'boost'  → 60 FPS en continu (intro, animations caméra)
//   'paused' → aucun rendu WebGL hors invalidation (caméra figée sur l'écran :
//              l'OS vit dans l'iframe, la scène 3D n'a rien à recalculer)
//   'auto'   → 60 FPS quand CameraControls bouge, `idleFps` au repos (15 par
//              défaut, pour la respiration du chat ; 0 = aucune image au repos)
// Onglet caché → rendu coupé.
export function AdaptiveRenderer({ cameraControlsRef, mode = 'auto', idleFps = 15 }) {
  const { invalidate, set } = useThree()
  const intervalRef = useRef(null)
  const restingRef  = useRef(false)
  const modeRef     = useRef(mode)
  const idleFpsRef  = useRef(idleFps)

  const apply = useCallback(() => {
    // Un seul intervalle à la fois (l'ancienne version en empilait un par
    // événement 'rest' → invalidations en double, triple…)
    if (intervalRef.current) {
      clearInterval(intervalRef.current)
      intervalRef.current = null
    }

    if (document.hidden) { set({ frameloop: 'never' }); return }

    const m = modeRef.current
    if (m === 'boost' || (m === 'auto' && !restingRef.current)) {
      set({ frameloop: 'always' })
      return
    }

    set({ frameloop: 'demand' })
    invalidate()
    const fps = idleFpsRef.current
    if (m === 'auto' && fps > 0) intervalRef.current = setInterval(() => invalidate(), 1000 / fps)
  }, [invalidate, set])

  useEffect(() => {
    modeRef.current = mode
    idleFpsRef.current = idleFps
    apply()
  }, [mode, idleFps, apply])

  useEffect(() => {
    const controls = cameraControlsRef.current
    const onWake = () => { restingRef.current = false; apply() }
    const onRest = () => { restingRef.current = true;  apply() }

    controls?.addEventListener('wake', onWake)
    controls?.addEventListener('rest', onRest)
    document.addEventListener('visibilitychange', apply)

    return () => {
      if (intervalRef.current) clearInterval(intervalRef.current)
      intervalRef.current = null
      controls?.removeEventListener('wake', onWake)
      controls?.removeEventListener('rest', onRest)
      document.removeEventListener('visibilitychange', apply)
    }
  }, [cameraControlsRef, apply])

  return null
}
