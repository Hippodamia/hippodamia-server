import { Context } from "cordis"

/** 根作用域：进程级服务（settings / bot / i18n / rooms）都挂在这里 */
export const rootCtx = new Context()
