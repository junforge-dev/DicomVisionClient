<script setup lang="ts">
import PacsBasicPasswordOption from '../../components/sidebar/settings/PacsBasicPasswordOption.vue'
import type { PacsAuthType, PacsDicomwebProfile } from '../../composables/ui/useUiPreferences'
import { pacsAuthLabel, pacsProfileIssue } from '../../composables/pacs/pacsProfileUtils'

defineProps<{ profile: PacsDicomwebProfile; isZh: boolean }>()
const emit = defineEmits<{ update: [patch: Partial<PacsDicomwebProfile>] }>()
const authOptions: PacsAuthType[] = ['none', 'basic', 'bearer']
</script>

<template>
  <template v-if="profile.protocol === 'dicomweb'">
    <label class="mobile-settings__field">
      <span>{{ isZh ? '认证' : 'Auth' }}</span>
      <select
        class="mobile-settings__select"
        data-testid="mobile-pacs-auth"
        :value="profile.authType"
        @change="emit('update', { authType: ($event.target as HTMLSelectElement).value as PacsAuthType })"
      >
        <option v-for="auth in authOptions" :key="auth" :value="auth">{{ pacsAuthLabel(auth, isZh) }}</option>
      </select>
    </label>
    <template v-if="profile.authType === 'basic'">
      <label class="mobile-settings__field">
        <span>{{ isZh ? '用户名' : 'Username' }}</span>
        <input class="mobile-settings__input" :value="profile.username" @input="emit('update', { username: ($event.target as HTMLInputElement).value })" />
      </label>
      <label class="mobile-settings__field">
        <span>{{ isZh ? '密码' : 'Password' }}</span>
        <input
          class="mobile-settings__input" type="password" autocomplete="off" spellcheck="false"
          :value="profile.password" @input="emit('update', { password: ($event.target as HTMLInputElement).value })"
        />
      </label>
      <PacsBasicPasswordOption :is-zh="isZh" :profile="profile" @update="emit('update', $event)" />
    </template>
    <label v-else-if="profile.authType === 'bearer'" class="mobile-settings__field">
      <span>{{ isZh ? '访问令牌' : 'Bearer token' }}</span>
      <input
        class="mobile-settings__input" type="password" autocomplete="off" spellcheck="false"
        :value="profile.bearerToken" @input="emit('update', { bearerToken: ($event.target as HTMLInputElement).value })"
      />
    </label>
  </template>
  <p v-if="pacsProfileIssue(profile, isZh)" class="pacs-issue">{{ pacsProfileIssue(profile, isZh) }}</p>
</template>

<style scoped>
.pacs-issue {
  grid-column: 1 / -1;
  margin: 0;
  color: var(--theme-text-primary);
  font-size: 12px;
  line-height: 1.5;
}
</style>
