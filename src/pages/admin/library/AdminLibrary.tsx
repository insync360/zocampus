import { getActiveLoans, getLibraryBooks, getOverdueLoans } from '@/mock'
import { useLiveData } from '@/store'
import { PageHeader, Tabs, TabsContent, TabsList, TabsTrigger, useTabParam } from '@/components/app'
import { CatalogueTab, DeskTab, OverdueTab } from './LibraryTabs'

const TABS = ['catalogue', 'desk', 'overdue']

/** /admin/library: the catalogue, the issue and return desk (₹2 a day for late returns), and overdue books. ?tab=. */
export default function AdminLibrary() {
  useLiveData()
  const [param, setTab] = useTabParam('catalogue')
  const tab = TABS.includes(param) ? param : 'catalogue'
  const books = getLibraryBooks()
  const copies = books.reduce((s, b) => s + b.copies, 0)
  const overdue = getOverdueLoans().length

  return (
    <>
      <PageHeader module="ops" title="Library" subtitle={`${books.length} titles · ${copies} copies · ${getActiveLoans().length} on loan`} />
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="catalogue">Catalogue</TabsTrigger>
          <TabsTrigger value="desk">Issue and return</TabsTrigger>
          <TabsTrigger value="overdue" count={overdue || undefined}>
            Overdue
          </TabsTrigger>
        </TabsList>
        <TabsContent value="catalogue">
          <CatalogueTab />
        </TabsContent>
        <TabsContent value="desk">
          <DeskTab />
        </TabsContent>
        <TabsContent value="overdue">
          <OverdueTab />
        </TabsContent>
      </Tabs>
    </>
  )
}
