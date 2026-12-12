import { Context } from 'cordis'
import { Database } from 'minato'
import MemoryDriver from '@minatojs/driver-memory'
export async function database(t) {
  const app = new Context()
  const model = app.plugin(Database)
  await model
  const driver = app.plugin(MemoryDriver, {})
  await driver
  t.after(async () => {
    await driver.dispose()
    await model.dispose()
  })
  return app.database
}
