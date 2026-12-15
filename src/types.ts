export type Architecture = "aarch64" | "x86_64";

export interface NetworkConfig {
  allowedHosts: string[];
  allowedInternalHosts: string[];
  allowAll: boolean;
}

export interface TcpConfig {
  hosts: Record<string, string>;
}

export interface SecretConfig {
  env: string;
  hosts: string[];
}

export interface MountConfig {
  host: string;
  guest: string;
  readonly?: boolean;
}

export interface PigConfigFile {
  /** Project directory to the SHA-256 of its approved .pig.json. */
  trustedProjects?: Record<string, string>;
  image?: string;
  memory?: string;
  cpus?: number;
  envScript?: string;
  piConfigDir?: string;
  piExcludedPaths?: string[];
  network?: Partial<NetworkConfig>;
  tcp?: Partial<TcpConfig>;
  secrets?: Record<string, SecretConfig>;
  mounts?: MountConfig[];
}

export interface PigConfig {
  image: string;
  memory: string;
  cpus: number;
  envScript?: string;
  piConfigDir: string;
  piExcludedPaths: string[];
  network: NetworkConfig;
  tcp: TcpConfig;
  secrets: Record<string, SecretConfig>;
  mounts: MountConfig[];
  projectDir: string;
  projectConfigPath?: string;
  userConfigPath?: string;
}

export interface PigPaths {
  home: string;
  configFile: string;
  piProjectDir: string;
  imagesDir: string;
  checkpointsDir: string;
  runtimeDir: string;
  sslDir: string;
  gradleDir: string;
  sessionsDir: string;
  tmpDir: string;
}
