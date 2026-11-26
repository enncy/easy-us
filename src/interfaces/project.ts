import { Script } from './script';

export interface ProjectOptions<T extends Record<string, Script>> {
	name: string;
	/**
	 * 限定此项目中的所有脚本的匹配域名，如果为空则不限制
	 */
	domains?: string[];
	scripts: T;
}

export class Project<T extends Record<string, Script> = Record<string, Script>> implements ProjectOptions<T> {
	name: string;
	domains?: string[];
	scripts: T;

	constructor({ name, domains, scripts }: ProjectOptions<T>) {
		this.name = name;
		this.domains = domains;
		for (const key in scripts) {
			if (Object.prototype.hasOwnProperty.call(scripts, key)) {
				const element = scripts[key];
				element.projectName = name;
			}
		}
		this.scripts = scripts;
	}

	static create<T extends Record<string, Script>>(opts: ProjectOptions<T>): Project<T> {
		return new Project(opts);
	}

	/**
	 * 判断链接是否命中当前项目的域名限定（与 {@link ProjectOptions.domains domains} 的匹配规则一致：
	 * 未定义或为空数组时不限制，返回 true；否则只要 url 的 origin 包含任一域名即视为匹配）
	 * @param url 链接
	 */
	domainMatches(url: string): boolean {
		if (this.domains === undefined || this.domains.length === 0) {
			return true;
		}
		return this.domains.some((d) => new URL(url).origin.includes(d));
	}
}
