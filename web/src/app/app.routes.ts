import { Routes } from '@angular/router';
import { Inbox } from './inbox';
import { Publish } from './publish';
import { Review } from './review';
import { Reviewed } from './reviewed';
import { Settings } from './settings';

export const routes: Routes = [
  { path: '', component: Inbox },
  { path: 'reviewed', component: Reviewed },
  { path: 'pr/:owner/:repo/:number', component: Review },
  { path: 'pr/:owner/:repo/:number/publish', component: Publish },
  { path: 'settings', component: Settings },
  { path: '**', redirectTo: '' },
];
