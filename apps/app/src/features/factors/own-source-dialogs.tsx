import { useId, useState, type FormEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@hub/ui/components/alert-dialog'
import { Button } from '@hub/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@hub/ui/components/dialog'
import { Input } from '@hub/ui/components/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@hub/ui/components/select'
import { toast } from '@hub/ui/components/sonner'
import { COMMON_UNITS, OWN_FACTOR_LIMITS, tidyText } from '@hub/shared/factors'
import { SCOPES, SCOPE_INFO } from '@/features/emissions/types'
import { errorMessage } from '@/lib/api'
import {
  ownSourceNamesQueryOptions,
  useCreateOwnSource,
  useDeleteOwnSource,
  useRenameOwnSource,
  type ArchivedSource,
} from './own-factors'
import { sourceCategoriesQueryOptions, type Scope } from './queries'
import { checkValue, emptyValue, invalidProps, splitValues, type ValueErrors } from './value-draft'
import { Field, ValueFields } from './value-fields'

/*
  The company's own sources: add one (with its first factor), rename it, and
  delete an archived one that was never used. Mounted only while open, so each
  starts empty.
*/

/** Suggestions once each, ignoring capitals (the first spelling is kept) */
const distinct = (names: string[]) => {
  const seen = new Set<string>()
  return names.filter((name) => {
    const key = name.toLowerCase()
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/**
 * Category suggestions: the company's own categories of the scope first (so the
 * next source can reuse one), then the built-in ones. Any text is allowed.
 */
function CategoryInput({
  id,
  companyId,
  scope,
  value,
  onChange,
  error,
}: {
  id: string
  companyId: string
  scope: Scope
  value: string
  onChange: (value: string) => void
  error?: string
}) {
  const builtIn = useQuery(sourceCategoriesQueryOptions(scope))
  const own = useQuery(ownSourceNamesQueryOptions(companyId))
  const categories = distinct([
    ...(own.data?.categories ?? []).filter((option) => option.scope === scope).map((option) => option.category),
    ...(builtIn.data ?? []).map((option) => option.category),
  ])
  return (
    <>
      <Input
        id={id}
        className="h-10"
        list={`${id}-list`}
        autoComplete="off"
        maxLength={OWN_FACTOR_LIMITS.categoryLength}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder="e.g. Process gases"
        {...invalidProps(id, error)}
      />
      <datalist id={`${id}-list`}>
        {categories.map((category) => (
          <option key={category} value={category} />
        ))}
      </datalist>
    </>
  )
}

type SourceErrors = ValueErrors & Partial<Record<'category' | 'name' | 'unit', string>>

export function NewSourceDialog({ companyId, onClose }: { companyId: string; onClose: () => void }) {
  const id = useId()
  const create = useCreateOwnSource(companyId)
  // Units the company's own sources already use come first, then the common ones
  const ownNames = useQuery(ownSourceNamesQueryOptions(companyId))
  const units = distinct([...(ownNames.data?.units ?? []), ...COMMON_UNITS])
  const [scope, setScope] = useState<Scope>(1)
  const [category, setCategory] = useState('')
  const [name, setName] = useState('')
  const [unit, setUnit] = useState('')
  const [draft, setDraft] = useState(emptyValue)
  const [errors, setErrors] = useState<SourceErrors>({})
  const [failure, setFailure] = useState<string | null>(null)

  async function submit(event: FormEvent) {
    event.preventDefault()
    const checked = checkValue(draft)
    const source = { scope, category: tidyText(category), name: tidyText(name), unit: tidyText(unit) }
    const found: SourceErrors = {
      ...('errors' in checked ? checked.errors : {}),
      ...(source.category ? {} : { category: 'Enter a category' }),
      ...(source.name ? {} : { name: 'Enter a name' }),
      ...(source.unit ? {} : { unit: 'Enter the unit you measure it in' }),
    }
    setErrors(found)
    setFailure(null)
    if ('errors' in checked || Object.keys(found).length > 0) return
    try {
      await create.mutateAsync({ ...source, ...splitValues(checked.values) })
      toast.success(`Added ${source.name}`, { description: 'You can use it in Add emissions and in imports.' })
      onClose()
    } catch (error) {
      setFailure(errorMessage(error))
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[92svh] overflow-y-auto sm:max-w-xl">
        <form onSubmit={submit} noValidate className="grid min-w-0 grid-cols-1 gap-4">
          <DialogHeader>
            <DialogTitle>Create own source</DialogTitle>
            <DialogDescription>
              For something the built-in library doesn&apos;t have. Its scope and unit can&apos;t be changed later.
            </DialogDescription>
          </DialogHeader>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field id={`${id}-name`} label="Name" error={errors.name}>
              <Input
                id={`${id}-name`}
                className="h-10"
                autoComplete="off"
                maxLength={OWN_FACTOR_LIMITS.nameLength}
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="e.g. Welding gas (Ar/CO2)"
                {...invalidProps(`${id}-name`, errors.name)}
              />
            </Field>
            <Field id={`${id}-category`} label="Category" error={errors.category}>
              <CategoryInput
                id={`${id}-category`}
                companyId={companyId}
                scope={scope}
                value={category}
                onChange={setCategory}
                error={errors.category}
              />
            </Field>
            <Field id={`${id}-scope`} label="Scope">
              <Select value={String(scope)} onValueChange={(value) => setScope(Number(value) as Scope)}>
                <SelectTrigger id={`${id}-scope`} className="w-full data-[size=default]:h-10">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {SCOPES.map((option) => (
                    <SelectItem key={option} value={String(option)}>
                      {SCOPE_INFO[option].label} · {SCOPE_INFO[option].short}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field id={`${id}-unit`} label="Unit" error={errors.unit}>
              <Input
                id={`${id}-unit`}
                className="h-10"
                list={`${id}-units`}
                autoComplete="off"
                maxLength={OWN_FACTOR_LIMITS.unitLength}
                value={unit}
                onChange={(event) => setUnit(event.target.value)}
                placeholder="e.g. kg"
                {...invalidProps(`${id}-unit`, errors.unit)}
              />
              <datalist id={`${id}-units`}>
                {units.map((option) => (
                  <option key={option} value={option} />
                ))}
              </datalist>
            </Field>
          </div>

          <ValueFields draft={draft} onChange={setDraft} errors={errors} unit={tidyText(unit)} />

          {failure ? (
            <p role="alert" className="text-sm text-destructive">
              {failure}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" className="rounded-full" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" className="rounded-full" disabled={create.isPending}>
              {create.isPending ? 'Creating...' : 'Create source'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function RenameSourceDialog({
  companyId,
  source,
  onClose,
}: {
  companyId: string
  source: { id: string; scope: Scope; category: string; name: string }
  onClose: () => void
}) {
  const id = useId()
  const rename = useRenameOwnSource(companyId)
  const [category, setCategory] = useState(source.category)
  const [name, setName] = useState(source.name)
  const [errors, setErrors] = useState<SourceErrors>({})
  const [failure, setFailure] = useState<string | null>(null)

  async function submit(event: FormEvent) {
    event.preventDefault()
    const names = { category: tidyText(category), name: tidyText(name) }
    const found: SourceErrors = {
      ...(names.category ? {} : { category: 'Enter a category' }),
      ...(names.name ? {} : { name: 'Enter a name' }),
    }
    setErrors(found)
    setFailure(null)
    if (Object.keys(found).length > 0) return
    if (names.category === source.category && names.name === source.name) return onClose()
    try {
      await rename.mutateAsync({ id: source.id, ...names })
      toast.success(`Renamed to ${names.name}`)
      onClose()
    } catch (error) {
      setFailure(errorMessage(error))
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={submit} noValidate className="grid min-w-0 grid-cols-1 gap-4">
          <DialogHeader>
            <DialogTitle>Rename source</DialogTitle>
            <DialogDescription>Existing entries show the new name too.</DialogDescription>
          </DialogHeader>
          <Field id={`${id}-name`} label="Name" error={errors.name}>
            <Input
              id={`${id}-name`}
              className="h-10"
              autoComplete="off"
              maxLength={OWN_FACTOR_LIMITS.nameLength}
              value={name}
              onChange={(event) => setName(event.target.value)}
              {...invalidProps(`${id}-name`, errors.name)}
            />
          </Field>
          <Field id={`${id}-category`} label="Category" error={errors.category}>
            <CategoryInput
              id={`${id}-category`}
              companyId={companyId}
              scope={source.scope}
              value={category}
              onChange={setCategory}
              error={errors.category}
            />
          </Field>
          {failure ? (
            <p role="alert" className="text-sm text-destructive">
              {failure}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" className="rounded-full" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" className="rounded-full" disabled={rename.isPending}>
              {rename.isPending ? 'Saving...' : 'Save'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function DeleteSourceDialog({
  companyId,
  source,
  onClose,
}: {
  companyId: string
  source: ArchivedSource
  onClose: () => void
}) {
  const remove = useDeleteOwnSource(companyId)
  const [failure, setFailure] = useState<string | null>(null)
  return (
    <AlertDialog open onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete {source.name}?</AlertDialogTitle>
          <AlertDialogDescription>
            No entry uses it. The source and its factors are deleted for good; this can&apos;t be undone.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {failure ? (
          <p role="alert" className="text-sm text-destructive">
            {failure}
          </p>
        ) : null}
        <AlertDialogFooter>
          <AlertDialogCancel className="rounded-full">Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            className="rounded-full"
            disabled={remove.isPending}
            onClick={async (event) => {
              event.preventDefault() // keep the dialog open until it's done
              setFailure(null)
              try {
                await remove.mutateAsync(source.id)
                toast.success(`Deleted ${source.name}`)
                onClose()
              } catch (error) {
                setFailure(errorMessage(error))
              }
            }}
          >
            {remove.isPending ? 'Deleting...' : 'Delete'}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
