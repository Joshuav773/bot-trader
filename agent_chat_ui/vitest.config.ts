import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    include: ['api/**/*.test.ts'],
    // Several test files exercise the recommendations store's real file-fallback path (a fixed
    // OS temp file, since createKvStore's filename isn't injectable) -- running test files in
    // parallel races different files' writes/cleanup against that same physical file. Serialize
    // file execution rather than try to give each file its own isolated path.
    fileParallelism: false,
  },
})
