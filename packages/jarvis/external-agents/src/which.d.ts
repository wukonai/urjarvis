declare module 'which' {
  interface WhichOptions {
    path?: string
    pathExt?: string
    colon?: string
    all?: boolean
    nothrow?: boolean
  }
  function which(cmd: string, opt?: WhichOptions & { all?: false; nothrow?: false }): Promise<string>
  function which(cmd: string, opt: WhichOptions & { all?: false; nothrow: true }): Promise<string | null>
  function which(cmd: string, opt: WhichOptions & { all: true; nothrow?: false }): Promise<string[]>
  function which(cmd: string, opt: WhichOptions & { all: true; nothrow: true }): Promise<string[] | null>
  export default which
}
