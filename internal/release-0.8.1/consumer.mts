import * as React from 'react'
import { createForm, typed } from '@shikiform/react'
const form = createForm({ initialValues: { name: '' } })
const F = typed(form)
export const Demo = () => React.createElement(F.Field, { name: 'name' })
const submitted: Promise<{name:string}> = form.submit()
void submitted
