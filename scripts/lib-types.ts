import { createForm, defineEffects, Field, snapshot, toRaw, useForm, useQueryTable, type ComboOption, type DragProps } from '@shikiform/react'
import { createForm as createCoreForm, type FormInstance } from '@shikiform/core'
import { engineOf } from '@shikiform/core/internal'

const form = createForm<{ rows: { name: string }[] }>({
  initialValues: { rows: [] },
  fields: { 'rows.*.name': { required: true } },
})

type Built = [
  typeof createForm,
  typeof defineEffects,
  typeof Field,
  typeof useForm,
  typeof createCoreForm,
  typeof useQueryTable,
  typeof snapshot,
  typeof toRaw,
]

const built: Built = [createForm, defineEffects, Field, useForm, createCoreForm, useQueryTable, snapshot, toRaw]
const instance: FormInstance<{ rows: { name: string }[] }> = form
const option: ComboOption<string> | undefined = undefined
const drag: DragProps | undefined = undefined
void form
void built
void engineOf(instance)
void option
void drag
