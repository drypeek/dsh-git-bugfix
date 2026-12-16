import * as ReactNamespace from 'react'

const ReactApi = (
  typeof (ReactNamespace as { createElement?: unknown }).createElement === 'function'
    ? ReactNamespace
    : (ReactNamespace as { default?: typeof ReactNamespace }).default ?? ReactNamespace
) as typeof ReactNamespace

export const h = ReactApi.createElement
export const { useCallback, useEffect, useMemo, useRef, useState } = ReactApi
