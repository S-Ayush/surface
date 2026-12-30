// Stories for the split view (PLAN-040 S5). Plain CSF, as the activity stream's.
import { SplitView } from './SplitView.js';

export default { title: 'Shell/SplitView' };

export const ListAndDetail = () => (
  <div style={{ display: 'flex', height: '20rem' }}>
    <SplitView
      storageKey="story.split"
      listLabel="Items"
      detailLabel="Item"
      list={
        <ul>
          <li>
            <button type="button">First item</button>
          </li>
          <li>
            <button type="button">Second item</button>
          </li>
        </ul>
      }
      detail={<p>The chosen item.</p>}
    />
  </div>
);
